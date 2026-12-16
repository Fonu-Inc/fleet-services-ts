import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { StoredDeviceSetupRequest } from '../../../../device-setup-request.repository';
import { DeviceSetupRequestPricingService } from './device-setup-request-pricing.service';
import { DeviceStockPurchaseService } from './device-stock-purchase.service';
import { DeviceStockWaitlistRepository, type StockTx } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { DeviceStockCheckoutRepository } from '../../infrastructure/persistence/device-stock-checkout.repository';

/** Holds stock for a tenant's device setup request on approval, or a tenant's own activation request. */
@Injectable()
export class DeviceSetupStockApprovalService {
  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly repo: DeviceStockWaitlistRepository,
    @Inject(DeviceStockCheckoutRepository) private readonly checkouts: DeviceStockCheckoutRepository,
    @Inject(DeviceSetupRequestPricingService) private readonly tenantPricing: DeviceSetupRequestPricingService,
    @Inject(DeviceStockPurchaseService) private readonly purchases: DeviceStockPurchaseService,
  ) {}
  get enabled() { return this.repo.enabled; }
  /** Admin approval is the first time the tenant's reviewed selection can hold stock. */
  /** `chosen`: a device partner approving with its own picked units, which replace the reviewed mix. */
  async approveSetupStock(
    request: StoredDeviceSetupRequest, actorId: string, note: string | null, confirmedPlanCode?: string, chosen?: { partnerId: string; imeis: string[] },
  ) {
    return this.repo.atomic(async tx => {
      if (await this.checkouts.setupRequestStatus(tx, request.id) !== 'under_review') {
        throw new ConflictException(chosen ? 'Another partner already took this request.' : 'This device request is no longer under review.');
      }
      let plan = await this.checkouts.setupStockReview(tx, request.id);
      if (!plan) {
        // Older requests did not record consent for substitutions or a waitlist.
        const model = await this.checkouts.supportedModel(tx, request.manufacturer, request.model);
        if (!model) throw new ConflictException('This older request has no supported model. Ask the customer to review and submit a new request.');
        plan = { model_id: model.id, reviewed_mix: [{ modelId: model.id, quantity: request.quantity, replacement: false }], wait_for_remainder: false };
      }
      if (!request.requestingEmail) throw new ConflictException('The customer needs a valid email to receive stock offers.');
      const covered = await this.tenantPricing.coveredBySubscription(request.tenantId);
      // Priced even when all of it is waitlisted: stock that cannot be paid for is never reserved.
      if (!covered) await this.tenantPricing.chargesFor(request.tenantId, 1, tx, confirmedPlanCode);
      await this.repo.allocate(tx);
      const base = {
        tenant_id: request.tenantId, application_id: null, reference: request.referenceNumber,
        organisation: request.organisationName ?? request.tenantId, email: request.requestingEmail
      };
      await this.repo.insert({ ...base, id: request.id, catalog_id: plan.model_id, requested: request.quantity }, false, tx);
      let reserved = 0;
      const lines = chosen ? [{ modelId: plan.model_id, quantity: chosen.imeis.length, replacement: false }] : plan.reviewed_mix;
      for (const line of lines) {
        const id = line.replacement ? randomUUID() : request.id;
        if (line.replacement) await this.repo.insert({ ...base, id, catalog_id: line.modelId, requested: line.quantity, replaces_request_id: request.id }, false, tx);
        const held = await this.repo.hold(await this.repo.row(id, tx), false, tx, line.quantity, chosen);
        if (line.replacement) {
          if (!held) await this.checkouts.deleteRequest(tx, id);
          else await this.checkouts.joinWithHeld(tx, id, held);
        }
        reserved += held;
      }
      if (reserved < request.quantity && !plan.wait_for_remainder)
        throw new ConflictException('Stock changed since the customer reviewed it. Do not approve this quantity; ask the customer to review and submit again.');
      const charges = reserved && !covered ? await this.tenantPricing.chargesFor(request.tenantId, reserved, tx) : null;
      if (charges) {
        await this.checkouts.priceHeldSetupOffers(tx, request.id, charges.totalKobo / reserved);
      }
      const decisionNote = [note, reserved ? `${reserved} reserved; ${request.quantity - reserved} waitlisted` : 'No stock reserved; waiting for stock'].filter(Boolean).join(' · ');
      await this.repo.join(await this.repo.row(request.id, tx), tx);
      await this.repo.allocate(tx);
      // Last before commit, so a fleet refusal rolls back the holds and offers made above.
      await this.repo.setupRequests.decide({ id: request.id, tenantId: request.tenantId },
        { status: 'awaiting_payment', decidedBy: actorId, reason: note, charges, note: decisionNote });
      if (covered && reserved) await this.settleCovered(request.id, tx);
      return true;
    });
  }
  /** Units the waitlist later holds for a subscribed tenant's request are free too. */
  async settleCoveredWaitlist() {
    const requests = await this.repo.atomic(tx => this.checkouts.heldTenantSetupRequests(tx));
    for (const { id, tenant_id } of requests) {
      if (!(await this.tenantPricing.coveredBySubscription(tenant_id))) continue;
      await this.repo.atomic(tx => this.settleCovered(id, tx));
    }
  }
  /** The subscription pays: held units settle as a payment would, with no checkout or offer email. */
  private async settleCovered(requestId: string, tx: StockTx) {
    const offers = await this.checkouts.heldSetupOffers(tx, requestId);
    for (const offerId of offers) {
      await this.repo.markPaid(offerId, tx);
      // Covered units join the licence, so they show as covered and renew with it.
      const paid = await this.checkouts.paidSetupOffer(tx, offerId);
      if (paid) await this.tenantPricing.activateFirstStockPurchase(tx, paid.tenant_id, paid.quantity, new Date(paid.paid_at));
    }
    await this.checkouts.dropOfferEmails(tx, offers);
    await this.purchases.syncPaidSetup(requestId, tx, 'Covered by subscription');
  }
  async tenantActivationRequest(tenantId: string, email: string, catalogId: string, quantity: number) {
    return this.repo.atomic(async tx => {
      await this.tenantPricing.chargesFor(tenantId, 1, tx);
      const id = randomUUID();
      const reference = `DSR-${id.slice(0, 8).toUpperCase()}`;
      const name = await this.checkouts.organisationName(tx, tenantId);
      await this.repo.insert({ id, tenant_id: tenantId, application_id: null, reference, organisation: name || email, email, catalog_id: catalogId, requested: quantity }, true, tx);
      await this.repo.join(await this.repo.row(id, tx), tx);
      await this.repo.allocate(tx);
      return { requestId: id, reference };
    });
  }
}
