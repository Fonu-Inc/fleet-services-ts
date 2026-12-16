import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY, ForbiddenError } from './contexts/auth/session';
import { resolveActorUser } from './contexts/auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { allowanceMonth } from './charge-usage.use-case';
import { CommunicationRateService, RateNotConfiguredError } from './communication-rate.service';
import { ChannelDisabledError, type CommunicationChannel } from './communication-rates.repository';
import { EntitlementService } from './entitlement.service';
import { PLAN_ENTITLEMENTS_REPOSITORY, type PlanEntitlementsRepository } from './plan-entitlements.repository';
import { TENANT_ONBOARDING_REPOSITORY, type TenantOnboardingRepository } from './tenant-onboarding.repository';
import { TENANT_WALLET_REPOSITORY, type TenantWalletRepository } from './tenant-wallet.repository';

const MESSAGE_CHANNELS: CommunicationChannel[] = ['sms', 'whatsapp'];
const MAX_ESTIMATE_QUANTITY = 100_000;

export type UsageEstimate = {
  channel: CommunicationChannel;
  quantity: number;
  /** False when the platform has no live rate for the channel or has switched it off; nothing can be sent. */
  available: boolean;
  reason: string | null;
  unitRateKobo: number | null;
  coveredByAllowance: number;
  chargeableQuantity: number;
  totalKobo: number;
  balanceKobo: number;
  enoughBalance: boolean;
};

/**
 * What sending would cost before it happens, from the rate the platform admin set
 * and the plan's remaining monthly allowance. The charge itself still decides.
 */
@Injectable()
export class EstimateUsageUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(CommunicationRateService) private readonly rates: CommunicationRateService,
    @Inject(EntitlementService) private readonly entitlements: EntitlementService,
    @Inject(PLAN_ENTITLEMENTS_REPOSITORY) private readonly planEntitlements: PlanEntitlementsRepository,
    @Inject(TENANT_ONBOARDING_REPOSITORY) private readonly onboarding: TenantOnboardingRepository,
    @Inject(TENANT_WALLET_REPOSITORY) private readonly wallet: TenantWalletRepository,
  ) {}

  async execute(accessToken: string, channel: unknown, quantity: unknown) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.userRepository);
    if (actor.tenantId === 'system') throw new ForbiddenError('System actors do not hold a wallet');
    if (typeof channel !== 'string' || !MESSAGE_CHANNELS.includes(channel as CommunicationChannel)) {
      throw new BadRequestException('channel must be sms or whatsapp');
    }
    const units = Number(quantity ?? 1);
    if (!Number.isInteger(units) || units < 1 || units > MAX_ESTIMATE_QUANTITY) {
      throw new BadRequestException(`quantity must be a whole number from 1 to ${MAX_ESTIMATE_QUANTITY}`);
    }
    const data = await this.estimate(actor.tenantId, channel as CommunicationChannel, units);
    return { status: true, message: 'success', data };
  }

  async estimate(tenantId: string, channel: CommunicationChannel, quantity: number): Promise<UsageEstimate> {
    const balanceKobo = (await this.wallet.findByTenantId(tenantId))?.balanceKobo ?? 0;
    const base = { channel, quantity, balanceKobo };
    let unitRateKobo: number;
    try {
      unitRateKobo = (await this.rates.price(channel, quantity)).unitRateKobo;
    } catch (error) {
      if (error instanceof RateNotConfiguredError || error instanceof ChannelDisabledError) {
        return {
          ...base, available: false, reason: error.message, unitRateKobo: null,
          coveredByAllowance: 0, chargeableQuantity: 0, totalKobo: 0, enoughBalance: false,
        };
      }
      throw error;
    }
    const covered = Math.min(quantity, await this.allowanceLeft(tenantId));
    const chargeableQuantity = quantity - covered;
    const totalKobo = unitRateKobo * chargeableQuantity;
    return {
      ...base, available: true, reason: null, unitRateKobo,
      coveredByAllowance: covered, chargeableQuantity, totalKobo, enoughBalance: balanceKobo >= totalKobo,
    };
  }

  private async allowanceLeft(tenantId: string): Promise<number> {
    const planCode = (await this.onboarding.findByTenantId(tenantId))?.subscription?.planCode;
    if (!planCode) return 0;
    const included = await this.entitlements.monthlyAllowance(planCode, 'messages');
    if (included <= 0) return 0;
    const usage = await this.planEntitlements.findUsage(tenantId, allowanceMonth(new Date()));
    const used = usage.find((row) => row.item === 'messages')?.used ?? 0;
    return Math.max(0, included - used);
  }
}
