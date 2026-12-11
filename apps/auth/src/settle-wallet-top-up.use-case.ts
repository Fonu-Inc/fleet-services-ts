import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PaidAmount } from './contexts/payments';
import {
  TENANT_WALLET_REPOSITORY,
  type TenantWalletRepository,
} from './tenant-wallet.repository';
import {
  WALLET_TOP_UP_REPOSITORY,
  type StoredWalletTopUp,
  type WalletTopUpRepository,
} from './wallet-top-up.repository';
import { PlatformAlertPublisher } from './platform-alert.publisher';

export type SettleWalletTopUpOutcome =
  | 'credited'
  | 'not_found'
  | 'already_settled'
  | 'amount_mismatch';

type SettleResult = { outcome: SettleWalletTopUpOutcome; tenantId: string | null };

const PROVIDER_LABELS: Record<string, string> = { mtn_momo: 'MTN MoMo', card: 'Card', bank_transfer: 'Bank transfer' };

/**
 * Credits a tenant wallet for a confirmed top-up.
 *
 * The credit is written first under a key derived from the reference, then the
 * top-up is marked settled, so a crash between the two is repaired by the
 * provider's retry without crediting twice. The credited tenant is taken from
 * the stored row, never from the callback.
 */
@Injectable()
export class SettleWalletTopUpUseCase {
  private readonly logger = new Logger(SettleWalletTopUpUseCase.name);

  constructor(
    @Inject(WALLET_TOP_UP_REPOSITORY)
    private readonly walletTopUpRepository: WalletTopUpRepository,
    @Inject(TENANT_WALLET_REPOSITORY)
    private readonly tenantWalletRepository: TenantWalletRepository,
    @Inject(PlatformAlertPublisher) private readonly alerts: PlatformAlertPublisher,
  ) {}

  async execute(reference: string, paid?: PaidAmount): Promise<SettleResult> {
    const topUp = await this.walletTopUpRepository.findByReference(reference);
    if (!topUp) return { outcome: 'not_found', tenantId: null };
    // A declined card can be retried on the same reference, so a failed top-up still settles.
    if (topUp.status !== 'pending' && topUp.status !== 'failed') {
      return { outcome: 'already_settled', tenantId: topUp.tenantId };
    }
    if (!this.matchesPaid(topUp.amountKobo, paid)) {
      this.logger.warn(
        `wallet_top_up_amount_mismatch:${topUp.id}:expected=${topUp.amountKobo}:paid=${paid?.amountKobo ?? 'none'}:currency=${paid?.currency ?? 'none'}`,
      );
      await this.alerts.raise({
        alertType: 'billing_alerts',
        severity: 'high',
        subject: `Wallet top-up amount mismatch (${reference})`,
        body: `Tenant ${topUp.tenantId} paid ${paid?.amountKobo ?? 'an unknown amount'} kobo ${paid?.currency ?? ''} against a top-up of ${topUp.amountKobo} kobo NGN, so the wallet was not credited. Review it for a refund or a manual credit.`,
        context: {
          tenantId: topUp.tenantId,
          reference,
          expectedKobo: topUp.amountKobo,
          paidKobo: paid?.amountKobo ?? null,
          currency: paid?.currency ?? null,
        },
      });
      return { outcome: 'amount_mismatch', tenantId: topUp.tenantId };
    }

    await this.credit(topUp);
    const won = await this.walletTopUpRepository.markSettled(topUp.id, new Date());
    if (!won) return { outcome: 'already_settled', tenantId: topUp.tenantId };

    this.logger.log(
      `wallet_top_up_settled:${topUp.id}:tenant=${topUp.tenantId}:kobo=${topUp.amountKobo}`,
    );
    return { outcome: 'credited', tenantId: topUp.tenantId };
  }

  /** A declined or abandoned payment closes the top-up, so it stops showing as pending. */
  async fail(reference: string): Promise<boolean> {
    const topUp = await this.walletTopUpRepository.findByReference(reference);
    if (!topUp || !(await this.walletTopUpRepository.markFailed(topUp.id))) return false;
    this.logger.log(`wallet_top_up_failed:${topUp.id}:tenant=${topUp.tenantId}`);
    return true;
  }

  private matchesPaid(expectedKobo: number, paid?: PaidAmount): boolean {
    return paid?.amountKobo === expectedKobo && paid.currency?.toUpperCase() === 'NGN';
  }

  private async credit(topUp: StoredWalletTopUp): Promise<void> {
    await this.tenantWalletRepository.ensure(topUp.tenantId);
    const result = await this.tenantWalletRepository.credit(topUp.tenantId, topUp.amountKobo, {
      category: 'top_up',
      quantity: 1,
      unitRateKobo: topUp.amountKobo,
      reason: `Wallet top-up via ${PROVIDER_LABELS[topUp.provider] ?? topUp.provider}`,
      reference: topUp.reference,
      idempotencyKey: `topup:${topUp.reference}`,
    });
    if (!result.ok) {
      throw new Error(`Wallet top-up ${topUp.reference} could not be credited`);
    }
  }
}
