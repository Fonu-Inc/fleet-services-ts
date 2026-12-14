import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { orFallback } from '@shared/errors';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { TenantNotificationPublisher } from '../../../../tenant-notification.publisher';
import { AppConfigService } from '@shared/config';
import { tableExists, runIfLockFree } from '@shared/db';
import { emailButton, emailLayout, emailParagraph, MailerService } from '@shared/mailer';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { ONBOARDING_APPLICATION_REPOSITORY, type OnboardingApplicationRepository, type StoredOnboardingApplication, type StoredOnboardingDeviceRequest } from '@auth/onboarding/domain/onboarding-application.repository';
import { M2M_LICENSE_PLAN_REPOSITORY, type M2mLicensePlanRepository } from '@auth/onboarding/domain/m2m-license-plan.repository';
import { BILLING_SETTINGS_REPOSITORY, type BillingSettingsRepository } from '@auth/onboarding/domain/billing-settings.repository';
import { buildOrderSummary, installationFeeFor, toKobo, type OnboardingOrderSummary } from '@auth/onboarding/domain/onboarding-order';
import { loadInstallationFees } from '@auth/onboarding/application/use-cases/support/installation-fees';
import { loadTaxRateBp } from '@auth/onboarding/application/use-cases/support/billing-terms';
import { manufacturerStockKey } from '../support/manufacturer-stock-csv';
import type { StoredDeviceSetupRequest } from '../../../../device-setup-request.repository';
import { DeviceSetupRequestPricingService, DeviceSetupRequestUnpricedError } from './device-setup-request-pricing.service';
import { PAYMENT_GATEWAY, type PaymentGateway, type PaidAmount } from '../../../payments';
import { DeviceStockWaitlistRepository, type WaitlistRow, type StockOffer, type StockPayment } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';
import { OnboardingStockHoldRepository } from '../../infrastructure/persistence/onboarding-stock-hold.repository';
import { OnboardingStockHoldService } from './onboarding-stock-hold.service';
import { ACTIVE_JOB_STATUSES, type InstallationTimeSlot } from '@auth/installation/domain/installation-order';
import { notificationCopy } from '@auth/installation/domain/installer-notification';
import { ManageInstallationOrdersUseCases } from '@auth/installation';
import { ONBOARDING_PAYMENT_REPOSITORY, type OnboardingPaymentRepository } from '@auth/onboarding/domain/onboarding-payment.repository';
import { OrderQuotationService } from '@auth/onboarding/application/services/order-quotation.service';
import { ConfirmApplicationPaymentUseCase } from '@auth/onboarding/application/use-cases/pay-for-application.use-cases';

export const DEVICE_STOCK_PAYMENT_KIND = 'device_stock_offer';
const DEMO_SETUP_PAYMENT_NOTE = 'Dev test payment auto-confirmed';
const EMAIL_LOCK = 8246113070040;
const emailSubject = 'Devices are available for your TruckMoov request';
const number = (n: number | string | null) => Number(n ?? 0);
const html = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export function waitlistStatus(r: Pick<WaitlistRow, 'ready' | 'fallback_ready' | 'opted_out_at' | 'assigned' | 'requested' | 'offered' | 'payment_pending'>) {
  if (r.fallback_ready) return 'Auto-assignment failed';
  if (r.ready) return 'Paid, assigning devices';
  if (r.opted_out_at) return 'Opted out';
  if (r.assigned >= r.requested) return 'Fulfilled';
  if (r.payment_pending) return 'Payment pending';
  if (r.offered) return 'Stock offered';
  if (r.assigned) return 'Partially fulfilled';
  return 'Waiting for stock';
}

@Injectable()
export class DeviceStockWaitlistService {
  private readonly logger = new Logger(DeviceStockWaitlistService.name);
  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly repo: DeviceStockWaitlistRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(BILLING_SETTINGS_REPOSITORY) private readonly settings: BillingSettingsRepository,
    @Inject(DeviceSetupRequestPricingService) private readonly tenantPricing: DeviceSetupRequestPricingService,
    @Inject(PlatformAlertPublisher) private readonly alerts: PlatformAlertPublisher,
    @Inject(ManageInstallationOrdersUseCases) private readonly installations: ManageInstallationOrdersUseCases,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly onboardingPayments: OnboardingPaymentRepository,
    @Inject(OrderQuotationService) private readonly quotations: OrderQuotationService,
    @Inject(ConfirmApplicationPaymentUseCase) private readonly confirmOnboarding: ConfirmApplicationPaymentUseCase,
    @Optional() @Inject(TenantNotificationPublisher) private readonly notifications?: TenantNotificationPublisher,
    @Optional() @Inject(OnboardingStockHoldRepository) private readonly holds?: OnboardingStockHoldRepository,
    @Optional() @Inject(OnboardingStockHoldService) private readonly holdService?: OnboardingStockHoldService,
  ) {}
  get enabled() { return this.repo.enabled; }
  async modelsInInventory() {
    return this.enabled ? this.repo.modelsInInventory() : [];
  }
  async stock() {
    const models = this.enabled ? await this.repo.stock() : [];
    return { models, totals: models.reduce((a, m) => ({ available: a.available + m.available, held: a.held + m.held, paid: a.paid + m.paid }), { available: 0, held: 0, paid: 0 }) };
  }
  /** `models` narrows it to those manufacturer and model pairs: a device partner's view of the same waitlist. */
  async dashboard(models?: { manufacturer: string; model: string }[]) {
    const only = models && new Set(models.map(m => manufacturerStockKey(m.manufacturer, m.model)));
    const rows = (this.enabled ? await this.repo.list() : []).filter(r => !only || only.has(manufacturerStockKey(r.manufacturer ?? '', r.model ?? '')));
    return {
      requests: rows.map(r => this.present(r)),
      counts: {
        customersWaiting: new Set(rows.filter(r => r.waiting > 0).map(r => r.tenant_id)).size,
        unitsStillNeeded: rows.reduce((n, r) => n + r.waiting, 0),
        offersAwaitingPayment: (await Promise.all(rows.filter(r => r.offered > 0).map(r => this.repo.offers(r.id)))).flat().filter(o => o.state === 'held').length,
        paidReadyToAssign: rows.reduce((n, r) => n + r.fallback_ready, 0),
      },
    };
  }
  present(row: WaitlistRow) {
    const requested = row.requested - row.replaced;
    return {
      id: row.id, reference: row.reference, organisation: row.organisation, organisationEmail: row.email || null, model: row.model, manufacturer: row.manufacturer,
      requested, offered: row.offered, paid: row.paid, assigned: row.assigned, ready: row.ready, waiting: row.waiting,
      manualAssignmentRequired: row.fallback_ready > 0, joinedAt: row.joined_at, emailStatus: row.email_status, optedOut: !!row.opted_out_at, status: waitlistStatus({ ...row, requested }),
      partners: row.partners ?? [], supplier: row.supplier ?? null,
    };
  }
  async detail(id: string) {
    const row = await this.repo.row(id);
    return {
      ...this.present(row), offers: (await this.repo.offers(id)).map(o => this.presentOffer(o)),
      paidUnits: row.fallback_ready ? await this.repo.paidUnits(id) : []
    };
  }
  private presentOffer(o: StockOffer) {
    return {
      id: o.id, quantity: o.quantity, state: o.state, initialCheckout: o.initial_checkout, amountKobo: o.amount_kobo == null ? null : number(o.amount_kobo),
      createdAt: o.created_at, paidAt: o.paid_at, emailStatus: o.email_status, emailError: o.email_error
    };
  }
  private token(id: string) {
    const key = this.config.auth.jwtSecret;
    if (key.length < 16 || key === 'replace-me') throw new ServiceUnavailableException('Offer links are not configured');
    return createHmac('sha256', key).update(`truckmoov/device-stock-offer/v1/${id}`).digest('hex');
  }
  private authenticate(id: string, token: unknown) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
      !timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(this.token(id), 'hex'))) throw new NotFoundException('Stock request not found');
  }
  private link(id: string) {
    const url = new URL(`/stock-offer/${encodeURIComponent(id)}`, this.config.app.tenantAppUrl);
    // Use a fragment so the capability isn't sent with document requests, logs, or referrers.
    url.hash = `token=${this.token(id)}`;
    return url.toString();
  }
  private tenantOfferPath(id: string, rootId: string) {
    return `/stock-offer/${encodeURIComponent(id)}?request=${encodeURIComponent(rootId)}`;
  }
  async tenantPaymentOffers(tenantId: string, requestId: string) {
    return this.repo.atomic(async tx => {
      const rows = await tx.execute<{ id: string; manufacturer: string; model: string; quantity: number }[]>(`
        select r.id, m.manufacturer, m.model, sum(o.quantity)::int quantity
          from fleet_device_setup_requests f
          join device_stock_waitlist r on (r.id = f.id or r.replaces_request_id = f.id) and r.tenant_id = f.tenant_id
          join device_stock_offers o on o.request_id = r.id and o.state = 'held' and not o.initial_checkout
          join system_device_models m on m.id = r.catalog_id
          where f.id = ? and f.tenant_id = ? and r.application_id is null and r.opted_out_at is null
          group by r.id, m.manufacturer, m.model order by r.id`, [requestId, tenantId]);
      return rows.map(row => ({ ...row, path: this.tenantOfferPath(row.id, requestId) }));
    });
  }
  async tenantOfferAccess(tenantId: string, requestId: string, id: string) {
    const row = await this.repo.row(id);
    if (row.tenant_id !== tenantId || row.application_id || (row.replaces_request_id ?? row.id) !== requestId || !row.joined_at) {
      throw new NotFoundException('Device offer not found');
    }
    return { token: this.token(id) };
  }
  async customer(id: string, token: unknown) {
    this.authenticate(id, token);
    const row = await this.repo.row(id);
    if (!row.joined_at) throw new NotFoundException('Stock request not found');
    const offers = await Promise.all((await this.repo.offers(id)).filter(o => !o.initial_checkout).map(async o => {
      const amountKobo = o.state === 'held' && o.amount_kobo == null
        ? await this.price(row, o.quantity).catch(error => {
          if (error instanceof ConflictException || error instanceof DeviceSetupRequestUnpricedError) return null;
          throw error;
        })
        : o.amount_kobo == null ? null : number(o.amount_kobo);
      const { emailError: _emailError, emailStatus: _emailStatus, ...offer } = this.presentOffer(o);
      return { ...offer, amountKobo };
    }));
    return { ...this.present(row), offers };
  }
  private async price(row: WaitlistRow, quantity: number) {
    if (!row.application_id) return this.repo.atomic(async tx => (await this.tenantPricing.chargesFor(row.tenant_id, quantity, tx)).totalKobo);
    return toKobo((await this.onboardingQuote(row.application_id, quantity)).totalNgn);
  }
  private async onboardingQuote(applicationId: string, quantity: number) {
    const application = await this.applications.findById(applicationId);
    const plan = application?.m2mPlanCode && await this.plans.findByCode(application.m2mPlanCode);
    if (!application || !plan || (application.billingCycle === 'monthly' && plan.perDeviceMonthlyNgn === null)) throw new ConflictException('Pricing for this request is unavailable');
    const [fees, tax] = await Promise.all([loadInstallationFees(this.settings), loadTaxRateBp(this.settings)]);
    return buildOrderSummary(plan, quantity, installationFeeFor(application.applicantType, fees), tax, 0, application.billingCycle);
  }
  async checkout(id: string, offerId: string, token: unknown, reviewedAmount: unknown) {
    this.authenticate(id, token);
    const row = await this.repo.row(id);
    // Onboarding keeps its existing checkout. Demo mode applies to tenant device requests.
    const demo = this.gateway.demo === true && !row.application_id;
    if (!demo && (!this.gateway.isConfigured() || this.gateway.demo)) throw new ServiceUnavailableException('Payments are not configured');
    const offer = (await this.repo.offers(id)).find(o => o.id === offerId && !o.initial_checkout && (o.state === 'held' || demo && o.state === 'paid'));
    if (!row.joined_at || !offer || row.opted_out_at) throw new ConflictException('This offer is no longer payable');
    const orderSummary = row.application_id ? await this.onboardingQuote(row.application_id, offer.quantity) : null;
    const currentPrice = orderSummary ? toKobo(orderSummary.totalNgn) : offer.amount_kobo == null ? await this.price(row, offer.quantity) : number(offer.amount_kobo);
    const amount = offer.amount_kobo == null ? currentPrice : number(offer.amount_kobo);
    if (!Number.isSafeInteger(amount) || amount < 1 || reviewedAmount !== amount) throw new ConflictException('Review the current offer amount before paying');
    const claim = await this.repo.atomic(async tx => {
      const fresh = (await this.repo.offers(id, tx)).find(o => o.id === offerId);
      if (!fresh || (fresh.amount_kobo != null && number(fresh.amount_kobo) !== amount)) throw new ConflictException('Review the current offer before paying');
      const [existing] = await tx.execute<StockPayment[]>("select * from device_stock_offer_payments where offer_id=? and state in ('starting','pending','paid')", [offerId]);
      if (demo && fresh.state === 'paid' && existing?.provider === 'demo' && existing.state === 'paid' && number(existing.amount_kobo) === amount)
        return { autoPaid: true } as const;
      if (fresh.state !== 'held') throw new ConflictException('Review the current offer before paying');
      if (existing) {
        if (demo) throw new ConflictException('An existing payment is being confirmed. Refresh before trying again.');
        return { reference: existing.reference, url: existing.authorization_url, start: false } as const;
      }
      if (amount !== currentPrice) throw new ConflictException('This offer price has changed. Refresh before paying.');
      if (await this.repo.validHeldQuantity(offerId, tx) !== fresh.quantity)
        throw new ConflictException('Devices on this offer are no longer available. No payment was started.');
      const reference = `DSO-${randomUUID()}`;
      await tx.execute('update device_stock_offers set amount_kobo=? where id=?', [amount, offerId]);
      if (demo) {
        await tx.execute("insert into device_stock_offer_payments(reference,offer_id,provider,amount_kobo,state) values(?,?,'demo',?,'paid')",
          [reference, offerId, amount]);
        await this.repo.markPaid(offerId, tx);
        await this.advancePaidSetup(offerId, tx, DEMO_SETUP_PAYMENT_NOTE);
        return { autoPaid: true } as const;
      }
      await tx.execute("insert into device_stock_offer_payments(reference,offer_id,provider,amount_kobo,state,order_summary) values(?,?,?,?,'starting',?::jsonb)",
        [reference, offerId, this.gateway.name, amount, orderSummary ? JSON.stringify(orderSummary) : null]);
      return { reference, url: null, start: true } as const;
    });
    if ('autoPaid' in claim) return { autoPaid: true, authorizationUrl: null } as const;
    if (!claim.start) {
      if (!claim.url) throw new ConflictException('Checkout is being confirmed. Refresh before trying again.');
      return { authorizationUrl: claim.url };
    }
    const result = await this.gateway.initiateCharge({
      reference: claim.reference, amountKobo: amount, customerEmail: row.email,
      redirectUrl: row.application_id ? this.link(id).split('#')[0] : new URL(this.tenantOfferPath(id, row.replaces_request_id ?? id), this.config.app.tenantAppUrl).toString(), metadata: { kind: DEVICE_STOCK_PAYMENT_KIND, offerId }
    });
    if (!result.authorizationUrl) throw new ServiceUnavailableException('Checkout has not started');
    await this.repo.atomic(tx => tx.execute("update device_stock_offer_payments set authorization_url=?,state='pending',updated_at=now() where reference=? and state='starting'",
      [result.authorizationUrl, claim.reference]));
    return { authorizationUrl: result.authorizationUrl };
  }
  async verify(id: string, token: unknown) {
    this.authenticate(id, token);
    if (this.gateway.demo && !(await this.repo.row(id)).application_id) return this.customer(id, token);
    const entries = await this.repo.atomic(tx => tx.execute<StockPayment[]>(`select p.* from device_stock_offer_payments p
      join device_stock_offers o on o.id=p.offer_id where o.request_id=? and p.state in ('starting','pending')`, [id]));
    for (const p of entries) {
      const verified = await this.gateway.verifyCharge(p.reference);
      if (verified.paid) await this.settle(p.reference, p.provider, true, verified);
    }
    return this.customer(id, token);
  }
  async settle(reference: string, provider: string, success: boolean, paid: PaidAmount) {
    if (!this.enabled) return;
    const review = await this.repo.atomic(async tx => {
      // Locked: the return redirect and the webhook settle the same payment at once; only one may add the devices.
      const [p] = await tx.execute<StockPayment[]>('select * from device_stock_offer_payments where reference=? and provider=? for update', [reference, provider]);
      if (!p || p.state === 'paid' || p.state === 'review') return false;
      if (!success) {
        await tx.execute("update device_stock_offer_payments set state='failed',updated_at=now() where reference=? and state in ('starting','pending')", [reference]);
        return false;
      }
      const [o] = await tx.execute<StockOffer[]>('select * from device_stock_offers where id=?', [p.offer_id]);
      if (paid.amountKobo !== number(p.amount_kobo) || paid.currency?.toUpperCase() !== 'NGN' || o?.state !== 'held') {
        await tx.execute("update device_stock_offer_payments set state='review',updated_at=now() where reference=?", [reference]);
        return true;
      }
      // A previous attempt can report success late. Keep the first genuine
      // successful payment; a second successful attempt goes to billing review.
      await tx.execute("update device_stock_offer_payments set state='failed',updated_at=now() where offer_id=? and reference<>? and state in ('starting','pending')", [p.offer_id, reference]);
      await this.repo.markPaid(o.id, tx);
      await tx.execute("update device_stock_offer_payments set state='paid',updated_at=now() where reference=?", [reference]);
      await this.advancePaidSetup(o.id, tx);
      return false;
    });
    if (success && !review) await this.bootstrapOnboarding(reference);
    if (review) await this.alerts.raise({
      alertType: 'billing_alerts', severity: 'high', subject: 'Device stock payment needs review',
      body: `Payment ${reference} did not match a payable stock offer. Review the provider payment and refund if required.`, context: { reference }
    });
  }
  /** A zero-stock applicant's first real batch is their onboarding payment. */
  private async bootstrapOnboarding(reference: string) {
    await this.repo.atomic(async tx => {
      const [first] = await tx.execute<{ reference: string; provider: string; order_summary: OnboardingOrderSummary; application_id: string; email: string }[]>(`
        select p.reference,p.provider,p.order_summary,r.application_id,r.email
        from device_stock_offer_payments p join device_stock_offers o on o.id=p.offer_id
        join device_stock_waitlist r on r.id=o.request_id
        join onboarding_applications a on a.id=r.application_id
        where p.reference=? and p.state='paid' and p.order_summary is not null and a.stage='payment'
        and not exists (select 1 from device_stock_waitlist x join device_stock_offers y on y.request_id=x.id
          where x.application_id=r.application_id and y.initial_checkout and y.state<>'cancelled')`, [reference]);
      if (!first) return;
      const app = await this.applications.findById(first.application_id);
      if (!app || app.stage !== 'payment' || await this.onboardingPayments.findPaidForApplication(app.id)) return;
      const row = await tx.execute<{ manufacturer: string; model: string; quantity: number }[]>(`select m.manufacturer,m.model,o.quantity
        from device_stock_offer_payments p join device_stock_offers o on o.id=p.offer_id
        join device_stock_waitlist r on r.id=o.request_id join system_device_models m on m.id=r.catalog_id where p.reference=?`, [reference]);
      const summary = { ...first.order_summary, deviceLines: row };
      const now = new Date();
      const amountKobo = toKobo(summary.totalNgn);
      if (!await this.onboardingPayments.findByReference(reference)) {
        const quote = await this.quotations.ensure(app, summary);
        await this.onboardingPayments.save({
          id: randomUUID(), applicationId: app.id, tenantId: app.tenantId,
          reference, provider: first.provider, amountKobo, authorizationUrl: null, billingEmail: first.email,
          planCode: summary.planCode, deviceCount: summary.deviceCount, orderSummary: summary, quotationId: quote.id, invoiceId: null,
          method: null, customerName: app.organizationName, note: null, autoReconciled: true, status: 'pending', paidAt: null, createdAt: now, updatedAt: now
        });
      }
      await this.confirmOnboarding.execute(reference, true, { amountKobo, currency: 'NGN' });
    });
  }
  async optOut(id: string, token: unknown) {
    this.authenticate(id, token);
    await this.repo.optOut(id);
    const row = await this.repo.row(id);
    if (!row.application_id) await this.repo.atomic(async tx => {
      if (await tableExists(tx.getConnection(), 'fleet_device_setup_requests')) await this.syncPaidSetup(row.replaces_request_id ?? row.id, tx, this.gateway.demo ? DEMO_SETUP_PAYMENT_NOTE : undefined);
    });
    return this.customer(id, token);
  }
  async assign(id: string, ids: unknown, actorId: string) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 500 || ids.some(i => typeof i !== 'string' || !i.length || i.length > 64) || new Set(ids).size !== ids.length) throw new BadRequestException('Select distinct paid devices');
    const row = await this.repo.row(id);
    const tenant = await this.repo.assign(id, ids, actorId);
    if (row.application_id) await this.installations.autoBindUnits(tenant, null, ids).catch(e => this.logger.warn(`stock_offer_bind_failed:${id}:${String(e)}`));
    return this.detail(id);
  }
  async resend(id: string, emailId: unknown) {
    await this.repo.row(id);
    await this.repo.atomic(async tx => {
      const [entry] = await tx.execute<{ id: string }[]>(`update device_stock_email set state='Pending',last_error=null,updated_at=now()
        where request_id=? and id=? and state='Failed' returning id`, [id, emailId === 'joined' ? `joined:${id}` : `offer:${String(emailId)}`]);
      if (!entry) throw new ConflictException('Only failed emails can be resent');
    });
  }
  /** Admin approval is the first time the tenant's reviewed selection can hold stock. */
  async approveSetupStock(request: StoredDeviceSetupRequest, actorId: string, note: string | null, confirmedPlanCode?: string) {
    return this.repo.atomic(async tx => {
      // No row lock: fleet writes this row when the decision is sent below.
      const [current] = await tx.execute<{ status: string }[]>('select status from fleet_device_setup_requests where id=?', [request.id]);
      if (current?.status !== 'under_review') throw new ConflictException('This device request is no longer under review.');
      let [plan] = await tx.execute<{ model_id: string; reviewed_mix: { modelId: string; quantity: number; replacement: boolean }[]; wait_for_remainder: boolean }[]>(
        'select model_id,reviewed_mix,wait_for_remainder from device_setup_stock_reviews where request_id=?', [request.id]);
      if (!plan) {
        // Older requests did not record consent for substitutions or a waitlist.
        const [model] = await tx.execute<{ id: string }[]>(`select id from system_device_models where status='supported'
          and lower(trim(manufacturer))=lower(trim(?)) and lower(trim(model))=lower(trim(?))`, [request.manufacturer, request.model]);
        if (!model) throw new ConflictException('This older request has no supported model. Ask the customer to review and submit a new request.');
        plan = { model_id: model.id, reviewed_mix: [{ modelId: model.id, quantity: request.quantity, replacement: false }], wait_for_remainder: false };
      }
      if (!request.requestingEmail) throw new ConflictException('The customer needs a valid email to receive stock offers.');
      // Check pricing even when everything goes on the waitlist. If there is
      // no approved plan selection, do not reserve stock that cannot be paid for.
      await this.tenantPricing.chargesFor(request.tenantId, 1, tx, confirmedPlanCode);
      await this.repo.allocate(tx);
      const base = {
        tenant_id: request.tenantId, application_id: null, reference: request.referenceNumber,
        organisation: request.organisationName ?? request.tenantId, email: request.requestingEmail
      };
      await this.repo.insert({ ...base, id: request.id, catalog_id: plan.model_id, requested: request.quantity }, false, tx);
      let reserved = 0;
      for (const line of plan.reviewed_mix) {
        const id = line.replacement ? randomUUID() : request.id;
        if (line.replacement) await this.repo.insert({ ...base, id, catalog_id: line.modelId, requested: line.quantity, replaces_request_id: request.id }, false, tx);
        const held = await this.repo.hold(await this.repo.row(id, tx), false, tx, line.quantity);
        if (line.replacement) {
          if (!held) await tx.execute('delete from device_stock_waitlist where id=?', [id]);
          else await tx.execute('update device_stock_waitlist set joined_at=now(), requested=? where id=?', [held, id]);
        }
        reserved += held;
      }
      if (reserved < request.quantity && !plan.wait_for_remainder)
        throw new ConflictException('Stock changed since the customer reviewed it. Do not approve this quantity; ask the customer to review and submit again.');
      const charges = reserved ? await this.tenantPricing.chargesFor(request.tenantId, reserved, tx) : null;
      if (charges) {
        const perUnit = charges.totalKobo / reserved;
        await tx.execute(`update device_stock_offers o set amount_kobo=o.quantity*?::bigint
          from device_stock_waitlist r where o.request_id=r.id and (r.id=? or r.replaces_request_id=?)
          and o.state='held'`, [perUnit, request.id, request.id]);
      }
      const decisionNote = [note, reserved ? `${reserved} reserved; ${request.quantity - reserved} waitlisted` : 'No stock reserved; waiting for stock'].filter(Boolean).join(' · ');
      await this.repo.join(await this.repo.row(request.id, tx), tx);
      await this.repo.allocate(tx);
      // Last before commit, so a fleet refusal rolls back the holds and offers made above.
      await this.repo.setupRequests.decide({ id: request.id, tenantId: request.tenantId },
        { status: 'awaiting_payment', decidedBy: actorId, reason: note, charges, note: decisionNote });
      return true;
    });
  }
  /** Staff can trigger a provider recheck but cannot assert that a charge succeeded. */
  async verifySetupPayment(id: string) {
    if (!this.gateway.demo && !this.gateway.isConfigured()) throw new ServiceUnavailableException('Payments are not configured');
    const attempts = this.gateway.demo ? [] : await this.repo.atomic(tx => tx.execute<StockPayment[]>(`select p.* from device_stock_offer_payments p
      join device_stock_offers o on o.id=p.offer_id join device_stock_waitlist r on r.id=o.request_id
      where r.application_id is null and (r.id=? or r.replaces_request_id=?) and p.state in ('starting','pending')`, [id, id]));
    for (const payment of attempts) {
      const verified = await this.gateway.verifyCharge(payment.reference);
      if (verified.paid) await this.settle(payment.reference, payment.provider, true, verified);
      else if (['abandoned', 'failed'].includes(verified.unpaidStatus ?? '')) await this.settle(payment.reference, payment.provider, false, verified);
    }
    const [row] = await this.repo.atomic(async tx => {
      if (await tableExists(tx.getConnection(), 'fleet_device_setup_requests')) await this.syncPaidSetup(id, tx, this.gateway.demo ? DEMO_SETUP_PAYMENT_NOTE : undefined);
      return tx.execute<{ paid: boolean }[]>(`select exists(select 1 from device_stock_offer_payments p
      join device_stock_offers o on o.id=p.offer_id join device_stock_waitlist r on r.id=o.request_id
      where r.application_id is null and (r.id=? or r.replaces_request_id=?) and p.state='paid') paid`, [id, id]);
    });
    return { verified: row?.paid === true };
  }
  private async advancePaidSetup(offerId: string, tx: Parameters<Parameters<DeviceStockWaitlistRepository['atomic']>[0]>[0], note?: string) {
    const [root] = await tx.execute<{ id: string; tenant_id: string; quantity: number; paid_at: Date }[]>(`select
      coalesce(r.replaces_request_id,r.id) id,r.tenant_id,o.quantity,o.paid_at from device_stock_offers o
      join device_stock_waitlist r on r.id=o.request_id where o.id=? and r.application_id is null and o.state='paid'`, [offerId]);
    if (!root) return;
    await this.recordPurchase(offerId, tx);
    await this.tenantPricing.activateFirstStockPurchase(tx, root.tenant_id, root.quantity, new Date(root.paid_at));
    if (await tableExists(tx.getConnection(), 'fleet_device_setup_requests')) await this.syncPaidSetup(root.id, tx, note);
  }
  /** Invoice and payment row for a paid tenant offer; does nothing once recorded. */
  private async recordPurchase(offerId: string, tx: Parameters<Parameters<DeviceStockWaitlistRepository['atomic']>[0]>[0]) {
    const [p] = await tx.execute<{ tenant_id: string; quantity: number; paid_at: Date; email: string; organisation: string; reference: string; provider: string; amount_kobo: string }[]>(`select
      r.tenant_id,o.quantity,o.paid_at,r.email,r.organisation,p.reference,p.provider,p.amount_kobo
      from device_stock_offers o join device_stock_waitlist r on r.id=o.request_id
      join device_stock_offer_payments p on p.offer_id=o.id and p.state='paid'
      where o.id=? and r.application_id is null and o.state='paid'`, [offerId]);
    if (p) await this.tenantPricing.recordStockPurchase(tx, {
      tenantId: p.tenant_id, reference: p.reference, provider: p.provider,
      amountKobo: number(p.amount_kobo), quantity: p.quantity, paidAt: new Date(p.paid_at), email: p.email, organisation: p.organisation
    });
  }
  /** Purchases paid before invoicing existed, or whose recording failed. */
  private async recordUninvoiced() {
    const offers = await this.repo.atomic(tx => tx.execute<{ offer_id: string }[]>(`select p.offer_id from device_stock_offer_payments p
      join device_stock_offers o on o.id=p.offer_id join device_stock_waitlist r on r.id=o.request_id
      where p.state='paid' and o.state='paid' and r.application_id is null
        and not exists(select 1 from onboarding_payments x where x.reference=p.reference) order by o.paid_at desc limit 50`));
    for (const { offer_id } of offers) await this.repo.atomic(tx => this.recordPurchase(offer_id, tx))
      .catch(error => this.logger.warn(`stock_purchase_invoice_retry:${offer_id}:${String(error)}`));
  }
  private async syncPaidSetup(id: string, tx: Parameters<Parameters<DeviceStockWaitlistRepository['atomic']>[0]>[0], note = 'Payment verified by provider') {
    // Ready once the payable offers in this batch are cleared. Waitlisted
    // units will have a new checkout and are not counted as paid.
    const [ready] = await tx.execute<{ tenant_id: string }[]>(`select f.tenant_id from fleet_device_setup_requests f
      where f.id=? and f.status in ('awaiting_payment','completed') and exists(
        select 1 from device_stock_waitlist r join device_stock_offers o on o.request_id=r.id
        where (r.id=f.id or r.replaces_request_id=f.id) and o.state='paid')
      and not exists(
        select 1 from device_stock_waitlist r join device_stock_offers o on o.request_id=r.id
        where (r.id=f.id or r.replaces_request_id=f.id) and o.state='held')`, [id]);
    // After commit: the payment stands even if fleet is down; verifying the payment again retries.
    if (ready) this.repo.afterCommit(tx, { kind: 'confirm-payment', requestId: id, tenantId: ready.tenant_id, note });
  }
  async tenantActivationRequest(tenantId: string, email: string, catalogId: string, quantity: number) {
    return this.repo.atomic(async tx => {
      await this.tenantPricing.chargesFor(tenantId, 1, tx);
      const id = randomUUID();
      const reference = `DSR-${id.slice(0, 8).toUpperCase()}`;
      const [name] = await tx.execute<{ name: string | null }[]>("select branding->>'organizationName' name from auth_organization_settings where tenant_id=?", [tenantId]);
      await this.repo.insert({ id, tenant_id: tenantId, application_id: null, reference, organisation: name?.name || email, email, catalog_id: catalogId, requested: quantity }, true, tx);
      await this.repo.join(await this.repo.row(id, tx), tx);
      await this.repo.allocate(tx);
      return { requestId: id, reference };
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
      for (const r of rows) await this.repo.join(r, tx);
      await this.repo.allocate(tx);
      return (await this.repo.forApplication(app.id, tx)).map(r => ({ ...this.present(r), availableNow: 0, offerUrl: this.link(r.id) }));
    });
  }
  async applicationView(id: string) {
    return Promise.all((await this.repo.forApplication(id)).filter(r => !r.replaces_request_id || r.paid > 0).map(async r => ({
      ...this.present(r),
      availableNow: (await this.repo.offers(r.id)).filter(o => o.initial_checkout && o.state !== 'cancelled').reduce((n, o) => n + o.quantity, 0),
      offerUrl: r.joined_at ? this.link(r.id) : null,
    })));
  }
  async sweep() {
    if (!this.enabled) return;
    const orm = await getAuthOrm(this.config.db);
    await runIfLockFree(orm, EMAIL_LOCK, async () => {
      // Paid units first: waitlisted shortfalls and unclaimed paid orders take stock before any unpaid offer.
      await this.repo.releaseUnpaidApprovalHolds().catch(error => this.logger.warn(`stock_legacy_hold_release_retry:${String(error)}`));
      await this.holdService?.fillWaitlisted().catch(error => this.logger.warn(`stock_paid_fill_retry:${String(error)}`));
      for (const reference of await this.repo.unallocatedPaidReferences().catch(() => [] as string[])) {
        await this.confirmOnboarding.execute(reference, true).catch(error => this.logger.warn(`stock_paid_allocation_retry:${reference}:${String(error)}`));
      }
      await this.repo.atomic(tx => this.repo.allocate(tx)).catch(error => this.logger.warn(`stock_allocation_retry:${String(error)}`));
      await this.sendPending().catch(error => this.logger.warn(`stock_offer_email_retry:${String(error)}`));
      await this.sendInstallerNotices().catch(error => this.logger.warn(`stock_installation_notices_retry:${String(error)}`));
      await this.assignPending();
      await this.recordUninvoiced();
      if (this.gateway.isConfigured() && !this.gateway.demo) {
        for (const { reference } of await this.repo.abandonedCandidates()) {
          await orFallback(async () => {
            const verified = await this.gateway.verifyCharge(reference);
            if (verified.paid) await this.confirmOnboarding.execute(reference, true, verified);
            else if (verified.unpaidStatus === 'failed' || verified.unpaidStatus === 'abandoned' || verified.unpaidStatus === 'missing') {
              await this.confirmOnboarding.execute(reference, false, verified);
            }
          }, undefined, error => this.logger.warn(`stock_checkout_verification_failed:${reference}:${String(error)}`));
        }
      }
    });
  }
  async assignPending() {
    for (const id of await this.repo.pendingAutomaticAssignments()) {
      await orFallback(async () => {
        const { tenantId, moved, failed } = await this.repo.autoAssign(id);
        if (failed) this.logger.warn(`stock_auto_assignment_needs_review:${id}:${failed}`);
        // Binding to an installation unit is separate; scheduling binds it if no job exists yet.
        if (moved.length && (await this.repo.row(id)).application_id) await this.installations.autoBindUnits(tenantId, null, moved)
          .catch(e => this.logger.warn(`stock_offer_bind_failed:${id}:${String(e)}`));
      }, undefined, error => this.logger.warn(`stock_auto_assignment_retry:${id}:${String(error)}`));
    }
  }
  /** Stock jobs use two independent, retryable notification-service handoffs. */
  async sendInstallerNotices() {
    if (!this.notifications) return;
    const publisher = this.notifications;
    const notices = await this.repo.atomic(tx => tx.execute<{
      id: string; installer_id: string; notice_key: string; order_number: string; scheduled_date: Date | string;
      time_slot: InstallationTimeSlot; email: string; phone_number: string;
      stock_email_notice_key: string | null; stock_sms_notice_key: string | null;
    }[]>(`select j.id, j.installer_id, j.order_number, j.scheduled_date, j.time_slot, i.email, i.phone_number,
      j.stock_email_notice_key, j.stock_sms_notice_key, n.notice_key
      from installation_orders j join installers i on i.id = j.installer_id
      cross join lateral (select j.installer_id || ':' || extract(epoch from j.assigned_at)::text notice_key) n
      where j.stock_offer_id is not null and j.status in (?) and j.assigned_at is not null
        and (j.stock_email_notice_key is distinct from n.notice_key or j.stock_sms_notice_key is distinct from n.notice_key)
      order by j.updated_at, j.id limit 30`, [[...ACTIVE_JOB_STATUSES]]));
    for (const job of notices) {
      const copy = notificationCopy('job_assigned', {
        jobNumber: job.order_number, scheduledDate: new Date(job.scheduled_date), timeSlot: job.time_slot,
      });
      await Promise.allSettled((['email', 'sms'] as const).map(async channel => {
        const column = channel === 'email' ? 'stock_email_notice_key' : 'stock_sms_notice_key';
        if (job[column] === job.notice_key) return;
        const recipient = channel === 'email' ? job.email : job.phone_number;
        await orFallback(async () => {
          const eventId = createHash('sha256').update(`stock-installation:${job.id}:${job.notice_key}:${channel}`).digest('hex');
          await publisher.publish({
            tenantId: SYSTEM_TENANT_ID, recipient, channel, notificationType: 'job_assigned',
            content: channel === 'email' ? `${copy.title}\n\n${copy.body}` : `${copy.title}. ${copy.body}`,
          }, eventId);
          await this.repo.atomic(tx => tx.execute(`update installation_orders set ${column} = ?
            where id = ? and installer_id || ':' || extract(epoch from assigned_at)::text = ?`, [job.notice_key, job.id, job.notice_key]));
        }, undefined, error => this.logger.warn(`stock_installation_notice_retry:${job.id}:${channel}:${String(error)}`));
      }));
    }
  }
  async sendPending() {
    const queue = await this.repo.atomic(tx => tx.execute<{ id: string; request_id: string; offer_id: string | null }[]>(`select e.id,e.request_id,e.offer_id
      from device_stock_email e join device_stock_waitlist r on r.id=e.request_id
      left join device_stock_offers o on o.id=e.offer_id where (e.state='Pending' or (e.state='Failed' and e.attempts < 5
        and e.updated_at < now() - (interval '1 minute' * power(2, e.attempts)))) and r.opted_out_at is null
      and (e.offer_id is null or o.state='held') order by e.updated_at,e.id limit 30`));
    for (const e of queue) {
      try {
        const r = await this.repo.row(e.request_id);
        const o = e.offer_id ? (await this.repo.offers(r.id)).find(o => o.id === e.offer_id) : null;
        if (r.opted_out_at || e.offer_id && o?.state !== 'held') continue;
        const model = `${r.manufacturer} ${r.model}`;
        const subject = o ? emailSubject : 'You joined the TruckMoov device stock waitlist';
        const waiting = r.replaces_request_id ? (await this.repo.row(r.replaces_request_id)).waiting : r.waiting;
        const text = o ? `${model}: ${o.quantity} available for this offer. ${waiting} still waitlisted.`
          : `You are on the waitlist for ${model}. We will email you when there are units available to offer.`;
        const url = o ? (r.application_id ? this.link(r.id)
          : new URL(this.tenantOfferPath(r.id, r.replaces_request_id ?? r.id), this.config.app.tenantAppUrl).toString()) : null;
        await this.mailer.send({
          to: r.email, subject, kind: o ? 'device_stock_offer' : 'device_stock_waitlist_joined',
          template: emailLayout({
            title: html(subject), preheader: html(text),
            body: emailParagraph(html(text)) + (url ? emailButton('Review offer and pay', html(url)) : '')
          })
        });
        await this.repo.atomic(tx => tx.execute("update device_stock_email set state='Sent',sent_at=now(),attempts=attempts+1,last_error=null,updated_at=now() where id=?", [e.id]));
      } catch (err) {
        const m = err instanceof Error ? err.message : 'Delivery failed';
        await this.repo.atomic(tx => tx.execute("update device_stock_email set state='Failed',last_error=?,attempts=attempts+1,updated_at=now() where id=?", [m.slice(0, 500), e.id]));
      }
    }
  }
}
