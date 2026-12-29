import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import {
  PaymentGatewayError, type ChargeInitiated, type ChargeRequest, type ChargeVerification, type PaymentCallback,
  type PaymentGateway, type RefundLookup, type RefundResult,
} from './payment-gateway.port';

export type StubChargeState = 'not_started' | 'in_progress' | 'paid' | 'failed' | 'cancelled';
type StubRow = { reference: string; amount_kobo: string; state: StubChargeState; paid_kobo: string | null;
  refund_outcome: 'processed' | 'pending' | 'failed'; refund_state: string | null };

/**
 * A provider that takes no money: staff set each charge's state by hand, so every order state,
 * late payments and refunds included, can be exercised on dev. It sends no callbacks.
 */
@Injectable()
export class StubPaymentGateway implements PaymentGateway {
  readonly name = 'stub';
  readonly demo = false;
  readonly signatureHeader = 'x-stub-signature';

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async em() { return (await getAuthOrm(this.config.db)).em.fork(); }

  isConfigured() { return true; }

  async initiateCharge(request: ChargeRequest): Promise<ChargeInitiated> {
    await (await this.em()).execute(`insert into payment_stub_charges(reference, amount_kobo) values (?, ?) on conflict (reference) do nothing`,
      [request.reference, request.amountKobo]);
    return { reference: request.reference, authorizationUrl: null, provider: this.name };
  }

  async verifyCharge(reference: string): Promise<ChargeVerification> {
    const row = await this.find(reference);
    const unpaid = { paid: false, amountKobo: null, currency: null, channel: null };
    if (!row) return { ...unpaid, unpaidStatus: 'missing' };
    if (row.state === 'paid') return { paid: true, amountKobo: Number(row.paid_kobo ?? row.amount_kobo), currency: 'NGN', channel: 'stub' };
    if (row.state === 'failed') return { ...unpaid, unpaidStatus: 'failed' };
    if (row.state === 'cancelled') return { ...unpaid, unpaidStatus: 'abandoned' };
    return { ...unpaid, inProgress: row.state === 'in_progress' };
  }

  async refund(reference: string, amountKobo?: number): Promise<RefundResult> {
    const row = await this.find(reference);
    if (!row || row.state !== 'paid') throw new PaymentGatewayError(this.name, 'Nothing was paid on this reference');
    if (row.refund_outcome === 'failed') throw new PaymentGatewayError(this.name, 'The stub refuses this refund');
    await (await this.em()).execute(`update payment_stub_charges set refund_state = ?, refunded_kobo = ?, updated_at = now() where reference = ?`,
      [row.refund_outcome, amountKobo ?? Number(row.paid_kobo ?? row.amount_kobo), reference]);
    return { status: row.refund_outcome, providerRefundId: `stub-${reference}` };
  }

  async getRefundStatus(reference: string): Promise<RefundLookup> {
    const row = await this.find(reference);
    const status = row?.refund_state;
    return { status: status === 'processed' || status === 'pending' || status === 'failed' ? status : 'unknown', providerRefundId: status ? `stub-${reference}` : null };
  }

  verifyCallbackSignature(): boolean { return false; }
  parseCallback(): PaymentCallback | null { return null; }

  /** Staff's lever: what the provider would now say about this charge, and how a refund of it would go. */
  async set(reference: string, change: { state?: StubChargeState; paidKobo?: number; refundOutcome?: 'processed' | 'pending' | 'failed' }) {
    const rows = await (await this.em()).execute<{ reference: string }[]>(`update payment_stub_charges set
        state = coalesce(?, state), paid_kobo = coalesce(?, paid_kobo), refund_outcome = coalesce(?, refund_outcome), updated_at = now()
      where reference = ? returning reference`, [change.state ?? null, change.paidKobo ?? null, change.refundOutcome ?? null, reference]);
    return rows.length > 0;
  }

  private async find(reference: string) {
    const [row] = await (await this.em()).execute<StubRow[]>('select * from payment_stub_charges where reference = ?', [reference]);
    return row ?? null;
  }
}
