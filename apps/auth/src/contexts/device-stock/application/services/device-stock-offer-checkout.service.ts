import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { tableExists } from '@shared/db';
import { ONBOARDING_APPLICATION_REPOSITORY, type OnboardingApplicationRepository } from '@auth/onboarding/domain/onboarding-application.repository';
import { M2M_LICENSE_PLAN_REPOSITORY, type M2mLicensePlanRepository } from '@auth/onboarding/domain/m2m-license-plan.repository';
import { BILLING_SETTINGS_REPOSITORY, type BillingSettingsRepository } from '@auth/onboarding/domain/billing-settings.repository';
import { buildOrderSummary, toKobo } from '@auth/onboarding/domain/onboarding-order';
import { installationFeesFrom, requiredInstallationFee, requiredTrackingDevicePrice } from '@auth/onboarding/application/use-cases/support/installation-fees';
import { loadTaxRateBp } from '@auth/onboarding/application/use-cases/support/billing-terms';
import { ONBOARDING_PAYMENT_REPOSITORY, type OnboardingPaymentRepository } from '@auth/onboarding/domain/onboarding-payment.repository';
import { OrderQuotationService } from '@auth/onboarding/application/services/order-quotation.service';
import { ConfirmApplicationPaymentUseCase } from '@auth/onboarding/application/use-cases/pay-for-application.use-cases';
import { PAYMENT_GATEWAY, type PaymentGateway, type PaidAmount } from '../../../payments';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';
import { DeviceSetupRequestPricingService, DeviceSetupRequestUnpricedError } from './device-setup-request-pricing.service';
import { DeviceStockOfferLinks } from './device-stock-offer-links';
import { DeviceStockPurchaseService } from './device-stock-purchase.service';
import { kobo, presentOffer, presentWaitlistRow } from '../support/device-stock-presenter';
import { DeviceStockWaitlistRepository, type WaitlistRow } from '../../infrastructure/persistence/device-stock-waitlist.repository';
import { DeviceStockCheckoutRepository } from '../../infrastructure/persistence/device-stock-checkout.repository';
import { cycleTerms } from '@auth/onboarding/domain/billing-cycle';

export const DEVICE_STOCK_PAYMENT_KIND = 'device_stock_offer';
const DEMO_SETUP_PAYMENT_NOTE = 'Dev test payment auto-confirmed';

/** A customer's stock offer: viewing, paying, opting out, and settling the provider's payment. */
@Injectable()
export class DeviceStockOfferCheckoutService {
  constructor(
    @Inject(DeviceStockWaitlistRepository) private readonly repo: DeviceStockWaitlistRepository,
    @Inject(DeviceStockCheckoutRepository) private readonly checkouts: DeviceStockCheckoutRepository,
    @Inject(DeviceStockPurchaseService) private readonly purchases: DeviceStockPurchaseService,
    @Inject(DeviceStockOfferLinks) private readonly links: DeviceStockOfferLinks,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(BILLING_SETTINGS_REPOSITORY) private readonly settings: BillingSettingsRepository,
    @Inject(DeviceSetupRequestPricingService) private readonly tenantPricing: DeviceSetupRequestPricingService,
    @Inject(PlatformAlertPublisher) private readonly alerts: PlatformAlertPublisher,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly onboardingPayments: OnboardingPaymentRepository,
    @Inject(OrderQuotationService) private readonly quotations: OrderQuotationService,
    @Inject(ConfirmApplicationPaymentUseCase) private readonly confirmOnboarding: ConfirmApplicationPaymentUseCase,
  ) {}
  get enabled() { return this.repo.enabled; }
  async tenantPaymentOffers(tenantId: string, requestId: string) {
    return this.repo.atomic(async tx => {
      const rows = await this.checkouts.tenantPayableOffers(tx, requestId, tenantId);
      return rows.map(row => ({ ...row, path: this.links.tenantOfferPath(row.id, requestId) }));
    });
  }
  async tenantOfferAccess(tenantId: string, requestId: string, id: string) {
    const row = await this.repo.row(id);
    if (row.tenant_id !== tenantId || row.application_id || (row.replaces_request_id ?? row.id) !== requestId || !row.joined_at) {
      throw new NotFoundException('Device offer not found');
    }
    return { token: this.links.token(id) };
  }
  async customer(id: string, token: unknown) {
    this.links.authenticate(id, token);
    const row = await this.repo.row(id);
    if (!row.joined_at) throw new NotFoundException('Stock request not found');
    const offers = await Promise.all((await this.repo.offers(id)).filter(o => !o.initial_checkout).map(async o => {
      const amountKobo = o.state === 'held' && o.amount_kobo == null
        ? await this.price(row, o.quantity).catch(error => {
          if (error instanceof ConflictException || error instanceof DeviceSetupRequestUnpricedError) return null;
          throw error;
        })
        : o.amount_kobo == null ? null : kobo(o.amount_kobo);
      const { emailError: _emailError, emailStatus: _emailStatus, ...offer } = presentOffer(o);
      return { ...offer, amountKobo };
    }));
    return { ...presentWaitlistRow(row), offers };
  }
  private async price(row: WaitlistRow, quantity: number) {
    if (!row.application_id) return this.repo.atomic(async tx => (await this.tenantPricing.chargesFor(row.tenant_id, quantity, tx)).totalKobo);
    return toKobo((await this.onboardingQuote(row.application_id, quantity)).totalNgn);
  }
  private async onboardingQuote(applicationId: string, quantity: number) {
    const application = await this.applications.findById(applicationId);
    const plan = application?.m2mPlanCode && await this.plans.findByCode(application.m2mPlanCode);
    if (!application || !plan || !cycleTerms(plan, application.billingCycle)) throw new ConflictException('Pricing for this request is unavailable');
    const [stored, tax, paid] = await Promise.all([
      this.settings.getAll(), loadTaxRateBp(this.settings), this.onboardingPayments.findPaidForApplication(application.id),
    ]);
    return buildOrderSummary(
      plan, quantity, requiredInstallationFee(application.applicantType, installationFeesFrom(stored)), requiredTrackingDevicePrice(stored),
      tax, 0, application.billingCycle, !paid,
    );
  }
  async checkout(id: string, offerId: string, token: unknown, reviewedAmount: unknown) {
    this.links.authenticate(id, token);
    const row = await this.repo.row(id);
    // Onboarding keeps its existing checkout. Demo mode applies to tenant device requests.
    const demo = this.gateway.demo === true && !row.application_id;
    if (!demo && (!this.gateway.isConfigured() || this.gateway.demo)) throw new ServiceUnavailableException('Payments are not configured');
    const offer = (await this.repo.offers(id)).find(o => o.id === offerId && !o.initial_checkout && (o.state === 'held' || demo && o.state === 'paid'));
    if (!row.joined_at || !offer || row.opted_out_at) throw new ConflictException('This offer is no longer payable');
    const orderSummary = row.application_id ? await this.onboardingQuote(row.application_id, offer.quantity) : null;
    const currentPrice = orderSummary ? toKobo(orderSummary.totalNgn) : offer.amount_kobo == null ? await this.price(row, offer.quantity) : kobo(offer.amount_kobo);
    const amount = offer.amount_kobo == null ? currentPrice : kobo(offer.amount_kobo);
    if (!Number.isSafeInteger(amount) || amount < 1 || reviewedAmount !== amount) throw new ConflictException('Review the current offer amount before paying');
    const claim = await this.repo.atomic(async tx => {
      const fresh = (await this.repo.offers(id, tx)).find(o => o.id === offerId);
      if (!fresh || (fresh.amount_kobo != null && kobo(fresh.amount_kobo) !== amount)) throw new ConflictException('Review the current offer before paying');
      const existing = await this.checkouts.livePayment(tx, offerId);
      if (demo && fresh.state === 'paid' && existing?.provider === 'demo' && existing.state === 'paid' && kobo(existing.amount_kobo) === amount)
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
      await this.checkouts.setOfferAmount(tx, offerId, amount);
      if (demo) {
        await this.checkouts.insertDemoPaidPayment(tx, reference, offerId, amount);
        await this.repo.markPaid(offerId, tx);
        await this.purchases.advancePaidSetup(offerId, tx, DEMO_SETUP_PAYMENT_NOTE);
        return { autoPaid: true } as const;
      }
      await this.checkouts.insertStartingPayment(tx, reference, offerId, this.gateway.name, amount, orderSummary);
      return { reference, url: null, start: true } as const;
    });
    if ('autoPaid' in claim) return { autoPaid: true, authorizationUrl: null } as const;
    if (!claim.start) {
      if (!claim.url) throw new ConflictException('Checkout is being confirmed. Refresh before trying again.');
      return { authorizationUrl: claim.url };
    }
    const result = await this.gateway.initiateCharge({
      reference: claim.reference, amountKobo: amount, customerEmail: row.email,
      redirectUrl: row.application_id ? this.links.link(id).split('#')[0] : new URL(this.links.tenantOfferPath(id, row.replaces_request_id ?? id), this.config.app.tenantAppUrl).toString(), metadata: { kind: DEVICE_STOCK_PAYMENT_KIND, offerId }
    });
    const authorizationUrl = result.authorizationUrl;
    if (!authorizationUrl) throw new ServiceUnavailableException('Checkout has not started');
    await this.repo.atomic(tx => this.checkouts.markPaymentPending(tx, claim.reference, authorizationUrl));
    return { authorizationUrl };
  }
  async verify(id: string, token: unknown) {
    this.links.authenticate(id, token);
    if (this.gateway.demo && !(await this.repo.row(id)).application_id) return this.customer(id, token);
    const entries = await this.repo.atomic(tx => this.checkouts.openPaymentsForRequest(tx, id));
    for (const p of entries) {
      const verified = await this.gateway.verifyCharge(p.reference);
      if (verified.paid) await this.settle(p.reference, p.provider, true, verified);
    }
    return this.customer(id, token);
  }
  async settle(reference: string, provider: string, success: boolean, paid: PaidAmount) {
    if (!this.enabled) return;
    const review = await this.repo.atomic(async tx => {
      // Only one of the return redirect and the webhook may add the devices.
      const p = await this.checkouts.lockPayment(tx, reference, provider);
      if (!p || p.state === 'paid' || p.state === 'review') return false;
      if (!success) {
        await this.checkouts.failOpenPayment(tx, reference);
        return false;
      }
      const o = await this.checkouts.offer(tx, p.offer_id);
      if (paid.amountKobo !== kobo(p.amount_kobo) || paid.currency?.toUpperCase() !== 'NGN' || o?.state !== 'held') {
        await this.checkouts.markPaymentForReview(tx, reference);
        return true;
      }
      // A late success from an earlier attempt: the first payment stands, a second goes to billing review.
      await this.checkouts.failOtherOpenPayments(tx, p.offer_id, reference);
      await this.repo.markPaid(o.id, tx);
      await this.checkouts.markPaymentPaid(tx, reference);
      await this.purchases.advancePaidSetup(o.id, tx, undefined, paid.channel);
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
      const first = await this.checkouts.firstBatchPayment(tx, reference);
      if (!first) return;
      const app = await this.applications.findById(first.application_id);
      if (!app || app.stage !== 'payment' || await this.onboardingPayments.findPaidForApplication(app.id)) return;
      const row = await this.checkouts.paymentDeviceLines(tx, reference);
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
    this.links.authenticate(id, token);
    await this.repo.optOut(id);
    const row = await this.repo.row(id);
    if (!row.application_id) await this.repo.atomic(async tx => {
      if (await tableExists(tx.getConnection(), 'fleet_device_setup_requests')) await this.purchases.syncPaidSetup(row.replaces_request_id ?? row.id, tx, this.gateway.demo ? DEMO_SETUP_PAYMENT_NOTE : undefined);
    });
    return this.customer(id, token);
  }
  /** Staff can trigger a provider recheck but cannot assert that a charge succeeded. */
  async verifySetupPayment(id: string) {
    if (!this.gateway.demo && !this.gateway.isConfigured()) throw new ServiceUnavailableException('Payments are not configured');
    const attempts = this.gateway.demo ? [] : await this.repo.atomic(tx => this.checkouts.openSetupPayments(tx, id));
    for (const payment of attempts) {
      const verified = await this.gateway.verifyCharge(payment.reference);
      if (verified.paid) await this.settle(payment.reference, payment.provider, true, verified);
      else if (['abandoned', 'failed'].includes(verified.unpaidStatus ?? '')) await this.settle(payment.reference, payment.provider, false, verified);
    }
    const verified = await this.repo.atomic(async tx => {
      if (await tableExists(tx.getConnection(), 'fleet_device_setup_requests')) await this.purchases.syncPaidSetup(id, tx, this.gateway.demo ? DEMO_SETUP_PAYMENT_NOTE : undefined);
      return this.checkouts.setupPaid(tx, id);
    });
    return { verified };
  }
}
