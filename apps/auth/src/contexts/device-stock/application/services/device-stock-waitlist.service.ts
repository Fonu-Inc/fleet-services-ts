import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { type StoredOnboardingApplication, type StoredOnboardingDeviceRequest } from '@auth/onboarding/domain/onboarding-application.repository';
import { ONBOARDING_PAYMENT_REPOSITORY, type OnboardingPaymentRepository } from '@auth/onboarding/domain/onboarding-payment.repository';
import { ManageInstallationOrdersUseCases } from '@auth/installation';
import { manufacturerStockKey } from '../support/manufacturer-stock-csv';
import { presentOffer, presentWaitlistRow } from '../support/device-stock-presenter';
import { DeviceStockOfferLinks } from './device-stock-offer-links';
import { DeviceStockWaitlistRepository } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { DeviceStockCheckoutRepository } from '../../infrastructure/persistence/device-stock-checkout.repository';
import { DeviceStockAssignmentRepository } from '../../infrastructure/persistence/device-stock-assignment.repository';
import { DeviceStockInventoryRepository } from '../../infrastructure/persistence/device-stock-inventory.repository';
import { OnboardingStockHoldRepository } from '../../infrastructure/persistence/onboarding-stock-hold.repository';
import { DeviceOrderWaitlist } from '../../../device-orders/application/device-order-waitlist';

/** The stock waitlist as staff and applicants see it: inventory, requests, joining and manual assignment. */
@Injectable()
export class DeviceStockWaitlistService {
  private readonly logger = new Logger(DeviceStockWaitlistService.name);
  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly repo: DeviceStockWaitlistRepository,
    @Inject(DeviceStockInventoryRepository) private readonly inventory: DeviceStockInventoryRepository,
    @Inject(DeviceStockAssignmentRepository) private readonly assignments: DeviceStockAssignmentRepository,
    @Inject(DeviceStockCheckoutRepository) private readonly checkouts: DeviceStockCheckoutRepository,
    @Inject(DeviceStockOfferLinks) private readonly links: DeviceStockOfferLinks,
    @Inject(ManageInstallationOrdersUseCases) private readonly installations: ManageInstallationOrdersUseCases,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly onboardingPayments: OnboardingPaymentRepository,
    @Optional() @Inject(OnboardingStockHoldRepository) private readonly holds?: OnboardingStockHoldRepository,
    @Optional() @Inject(DeviceOrderWaitlist) private readonly waitlist?: DeviceOrderWaitlist,
  ) {}
  get enabled() { return this.repo.enabled; }
  async modelsInInventory() {
    return this.enabled ? this.inventory.modelsInInventory() : [];
  }
  async stock() {
    const models = this.enabled ? await this.inventory.stock() : [];
    return { models, totals: models.reduce((a, m) => ({ available: a.available + m.available, held: a.held + m.held, paid: a.paid + m.paid }), { available: 0, held: 0, paid: 0 }) };
  }
  /** `models` narrows it to those manufacturer and model pairs: a device partner's view of the same waitlist. */
  async dashboard(models?: { manufacturer: string; model: string }[]) {
    const only = models && new Set(models.map(m => manufacturerStockKey(m.manufacturer, m.model)));
    const rows = (this.enabled ? await this.repo.list() : []).filter(r => !only || only.has(manufacturerStockKey(r.manufacturer ?? '', r.model ?? '')));
    return {
      requests: rows.map(r => presentWaitlistRow(r)),
      counts: {
        customersWaiting: new Set(rows.filter(r => r.waiting > 0).map(r => r.tenant_id)).size,
        unitsStillNeeded: rows.reduce((n, r) => n + r.waiting, 0),
        offersAwaitingPayment: (await Promise.all(rows.filter(r => r.offered > 0).map(r => this.repo.offers(r.id)))).flat().filter(o => o.state === 'held').length,
        paidReadyToAssign: rows.reduce((n, r) => n + r.fallback_ready, 0),
      },
    };
  }
  async detail(id: string) {
    const row = await this.repo.row(id);
    return {
      ...presentWaitlistRow(row), offers: (await this.repo.offers(id)).map(o => presentOffer(o)),
      paidUnits: row.fallback_ready ? await this.repo.paidUnits(id) : []
    };
  }
  async assign(id: string, ids: unknown, actorId: string) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(i => typeof i !== 'string' || !i.length || i.length > 64) || new Set(ids).size !== ids.length) throw new BadRequestException('Select distinct paid devices');
    const row = await this.repo.row(id);
    const tenant = await this.assignments.assign(id, ids, actorId);
    if (row.application_id) await this.installations.autoBindUnits(tenant, null, ids).catch(e => this.logger.warn(`stock_offer_bind_failed:${id}:${String(e)}`));
    return this.detail(id);
  }
  async resend(id: string, emailId: unknown) {
    await this.repo.row(id);
    await this.repo.atomic(async tx => {
      if (!await this.checkouts.requeueFailedEmail(tx, id, emailId === 'joined' ? `joined:${id}` : `offer:${String(emailId)}`)) throw new ConflictException('Only failed emails can be resent');
    });
  }
  async onboardingApproval(app: StoredOnboardingApplication, requests: StoredOnboardingDeviceRequest[]) {
    if (!this.enabled || !this.holds || !app.tenantId || !requests.length || requests.some(r => !r.deviceModelId)) return null;
    // No units are held at approval: they are claimed when the applicant's payment is confirmed.
    return this.repo.perApplication(app.id, async tx => {
      const free = new Map((await this.holds!.freeStock(tx)).map(m => [m.modelId, Number(m.available)]));
      let available = 0;
      for (const r of requests) {
        await this.repo.insert({
          id: r.id, tenant_id: app.tenantId!, application_id: app.id, reference: app.reference,
          organisation: app.organizationName, email: app.billingEmailVerifiedAt && app.billingEmail ? app.billingEmail : app.businessEmail,
          catalog_id: r.deviceModelId!, requested: r.quantity
        }, false, tx);
        const take = Math.min(r.quantity, free.get(r.deviceModelId!) ?? 0);
        free.set(r.deviceModelId!, (free.get(r.deviceModelId!) ?? 0) - take);
        available += take;
      }
      return available;
    });
  }
  async joinApplication(app: StoredOnboardingApplication) {
    if (app.status !== 'approved' || !app.tenantId) throw new ConflictException('This application cannot join the stock waitlist yet');
    return this.repo.atomic(async tx => {
      const pending = await this.onboardingPayments.findLatestForApplication(app.id);
      if (pending?.status === 'pending' || pending?.status === 'paid') throw new ConflictException('A payment already exists for this application');
      const rows = (await this.repo.forApplication(app.id, tx)).filter(r => !r.replaces_request_id);
      if (!rows.length) throw new NotFoundException('No model-specific requests found');
      for (const r of rows) {
        await this.repo.join(r, tx);
        // Nothing is held: the applicant is told when the model can be ordered again.
        if (r.waiting > 0) await this.waitlist?.joinApplication(tx, {
          applicationId: app.id, tenantId: app.tenantId, catalogId: r.catalog_id, quantity: r.waiting, email: r.email, organisation: r.organisation,
        });
      }
      return (await this.repo.forApplication(app.id, tx)).map(r => ({ ...presentWaitlistRow(r), availableNow: 0, offerUrl: this.links.link(r.id) }));
    });
  }
  async applicationView(id: string) {
    return Promise.all((await this.repo.forApplication(id)).filter(r => !r.replaces_request_id || r.paid > 0).map(async r => ({
      ...presentWaitlistRow(r),
      availableNow: (await this.repo.offers(r.id)).filter(o => o.initial_checkout && o.state !== 'cancelled').reduce((n, o) => n + o.quantity, 0),
      offerUrl: r.joined_at ? this.links.link(r.id) : null,
    })));
  }
}
