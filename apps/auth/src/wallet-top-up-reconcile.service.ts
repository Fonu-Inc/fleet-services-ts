import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import { PAYMENT_GATEWAY, type PaymentGateway } from './contexts/payments';
import { SettleWalletTopUpUseCase } from './settle-wallet-top-up.use-case';
import { WALLET_TOP_UP_REPOSITORY, type WalletTopUpRepository } from './wallet-top-up.repository';
import { errorMessage } from '@shared/errors';

export const WALLET_TOP_UP_RECONCILE_LOCK_ID = 8_246_113_070_021;
const INTERVAL_MS = 10 * 60 * 1000;
const STALE_AFTER_MS = 30 * 60 * 1000;
const BATCH = 50;

/**
 * Paystack sends no webhook for a declined or abandoned checkout, and a success
 * webhook can be missed, so pending top-ups are checked with the provider.
 */
@Injectable()
export class WalletTopUpReconcileService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WalletTopUpReconcileService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(WALLET_TOP_UP_REPOSITORY) private readonly topUps: WalletTopUpRepository,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(SettleWalletTopUpUseCase) private readonly settle: SettleWalletTopUpUseCase,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm' || this.gateway.demo) return;
    this.timer = setInterval(() => void sweepSafely(this.logger, 'wallet_top_up_reconcile', () => this.exclusively()), INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async exclusively(): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    await runIfLockFree(orm, WALLET_TOP_UP_RECONCILE_LOCK_ID, () => this.run());
  }

  async run(now: Date = new Date()): Promise<{ credited: number; failed: number }> {
    const stale = await this.topUps.findPendingBefore(new Date(now.getTime() - STALE_AFTER_MS), BATCH);
    let credited = 0;
    let failed = 0;
    for (const topUp of stale) {
      if (!topUp.reference) continue;
      try {
        const charge = await this.gateway.verifyCharge(topUp.reference);
        if (charge.paid) {
          if ((await this.settle.execute(topUp.reference, charge)).outcome === 'credited') credited += 1;
        } else if (charge.unpaidStatus && (await this.settle.fail(topUp.reference))) {
          failed += 1;
        }
      } catch (error) {
        this.logger.warn(`wallet_top_up_reconcile_failed:${topUp.id}:${errorMessage(error)}`);
      }
    }
    if (stale.length) this.logger.log(`wallet_top_up_reconcile:checked=${stale.length}:credited=${credited}:failed=${failed}`);
    return { credited, failed };
  }
}
