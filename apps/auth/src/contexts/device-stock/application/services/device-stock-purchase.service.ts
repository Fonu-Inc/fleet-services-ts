import { Inject, Injectable, Logger } from '@nestjs/common';
import { tableExists } from '@shared/db';
import { DeviceSetupRequestPricingService } from './device-setup-request-pricing.service';
import { kobo } from '../support/device-stock-presenter';
import { DeviceStockWaitlistRepository, type StockTx } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { DeviceStockCheckoutRepository } from '../../infrastructure/persistence/device-stock-checkout.repository';

/** What a paid tenant offer sets off: invoice, licence activation and fleet's payment confirmation. */
@Injectable()
export class DeviceStockPurchaseService {
  private readonly logger = new Logger(DeviceStockPurchaseService.name);
  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly repo: DeviceStockWaitlistRepository,
    @Inject(DeviceStockCheckoutRepository) private readonly checkouts: DeviceStockCheckoutRepository,
    @Inject(DeviceSetupRequestPricingService) private readonly tenantPricing: DeviceSetupRequestPricingService,
  ) {}
  async advancePaidSetup(offerId: string, tx: StockTx, note?: string, channel?: string | null) {
    const root = await this.checkouts.paidSetupOffer(tx, offerId);
    if (!root) return;
    await this.recordPurchase(offerId, tx, channel);
    await this.tenantPricing.activateFirstStockPurchase(tx, root.tenant_id, root.quantity, new Date(root.paid_at));
    if (await tableExists(tx.getConnection(), 'fleet_device_setup_requests')) await this.syncPaidSetup(root.id, tx, note);
  }
  /** Invoice and payment row for a paid tenant offer; does nothing once recorded. */
  private async recordPurchase(offerId: string, tx: StockTx, channel?: string | null) {
    const p = await this.checkouts.paidPurchase(tx, offerId);
    if (p) await this.tenantPricing.recordStockPurchase(tx, {
      tenantId: p.tenant_id, reference: p.reference, provider: p.provider,
      amountKobo: kobo(p.amount_kobo), quantity: p.quantity, paidAt: new Date(p.paid_at), email: p.email, organisation: p.organisation, channel,
    });
  }
  /** Purchases paid before invoicing existed, or whose recording failed. */
  async recordUninvoiced() {
    const offers = await this.repo.atomic(tx => this.checkouts.uninvoicedPaidOffers(tx));
    for (const { offer_id } of offers) await this.repo.atomic(tx => this.recordPurchase(offer_id, tx))
      .catch(error => this.logger.warn(`stock_purchase_invoice_retry:${offer_id}:${String(error)}`));
  }
  async syncPaidSetup(id: string, tx: StockTx, note = 'Payment verified by provider') {
    // Ready once this batch's payable offers clear; waitlisted units get their own checkout later.
    const ready = await this.checkouts.paidSetupRequest(tx, id);
    // After commit: the payment stands even if fleet is down; verifying the payment again retries.
    if (ready) this.repo.afterCommit(tx, { kind: 'confirm-payment', requestId: id, tenantId: ready.tenant_id, note });
  }
}
