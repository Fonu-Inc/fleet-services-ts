import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { SignupDeviceOrders } from '../../../device-orders/application/signup-device-orders';
import { createHash, randomBytes } from 'node:crypto';
import { parseStockSelections } from '@auth/device-stock/domain/onboarding-stock-alternatives';
import { gateShortLines, proposeMix } from '@auth/device-stock/domain/onboarding-stock-holds';
import { OnboardingStockHoldService } from '@auth/device-stock/application/services/onboarding-stock-hold.service';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage, orFallback } from '@shared/errors';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  PAYMENT_GATEWAY,
  PaymentGatewayError,
  type ChargeRequest,
  type PaidAmount,
  type PaymentGateway,
} from '../../../payments';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
  type StoredM2mLicensePlan,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  ONBOARDING_PAYMENT_REPOSITORY,
  RETRYABLE_PAYMENT_STATUSES,
  type OnboardingPaymentRepository,
  type OnboardingPaymentStatus,
  type StoredOnboardingPayment,
} from '@auth/onboarding/domain/onboarding-payment.repository';
import {
  BILLING_SETTINGS_REPOSITORY,
  type BillingSettingsRepository,
} from '@auth/onboarding/domain/billing-settings.repository';
import {
  buildOrderSummary,
  installationFeeFor,
  toKobo,
  type OnboardingOrderSummary,
} from '@auth/onboarding/domain/onboarding-order';
import { requestedDeviceCount } from '@auth/onboarding/domain/onboarding-application.support';
import { assertStageAdvance } from '@auth/onboarding/domain/onboarding-stage';
import { GetOnboardingApplicationUseCase } from './get-onboarding-application.use-case';
import { installationFeesFrom, requiredInstallationFee, requiredTrackingDevicePrice, requirePrice, telecomMasterSimNgnFrom } from './support/installation-fees';
import { loadTaxRateBp } from './support/billing-terms';
import { methodFromChannel } from '@auth/onboarding/domain/payment-method';
import { OnboardingDeviceInventoryService } from '../services/onboarding-device-inventory.service';
import { InvoiceIssuanceService } from '../services/invoice-issuance.service';
import { OrderQuotationService } from '../services/order-quotation.service';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';
import { cycleTerms } from '@auth/onboarding/domain/billing-cycle';

const PENDING_REUSE_WINDOW_MS = 30 * 60 * 1000;
const PAID_CURRENCY = 'NGN';

export class ApplicationNotPayableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ApplicationNotPayableError';
  }
}

export class BillingEmailNotVerifiedError extends Error {
  constructor() {
    super('Verify the billing email before paying');
    this.name = 'BillingEmailNotVerifiedError';
  }
}

export class PaymentProviderUnavailableError extends Error {
  constructor() {
    super('No payment provider is configured');
    this.name = 'PaymentProviderUnavailableError';
  }
}

export class ChargeRefusedError extends Error {
  constructor() {
    super('The payment provider refused to start this payment. Try again shortly.');
    this.name = 'ChargeRefusedError';
  }
}

function paymentProblem(payment: StoredOnboardingPayment): string | null {
  if (payment.status !== 'mismatch') return null;
  return 'We received a payment that does not match the amount due, so it was not accepted. Please contact support with your payment reference, or try paying again.';
}

type StockReview = NonNullable<Awaited<ReturnType<DeviceStockWaitlistRepository['reviewInitial']>>>;

function reviewedOrder(summary: OnboardingOrderSummary, review: StockReview) {
  return {
    ...summary,
    deviceLines: review.mix.map(({requestId,modelId,manufacturer,model,quantity,replacement})=>({requestId,modelId,manufacturer,model,quantity,replacement})),
  };
}

function reviewFingerprint(review: StockReview, order: OnboardingOrderSummary) {
  return createHash('sha256').update(JSON.stringify([review.fingerprint,order])).digest('hex');
}

@Injectable()
export class GetApplicationOrderUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY)
    private readonly plans: M2mLicensePlanRepository,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY)
    private readonly payments: OnboardingPaymentRepository,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(BILLING_SETTINGS_REPOSITORY)
    private readonly settings: BillingSettingsRepository,
    @Inject(OnboardingDeviceInventoryService)
    private readonly inventory?: OnboardingDeviceInventoryService,
    @Inject(DeviceStockWaitlistRepository) private readonly stock?: DeviceStockWaitlistRepository,
  ) {}

  async reviewStock(applicationId:string,token:string,input:unknown) {
    const application=await this.getApplication.resolve(applicationId,token);
    const selections=parseStockSelections(input);
    if (application.stage!=='payment' || !this.stock) return null;
    const payment=await this.payments.findLatestForApplication(application.id);
    if (payment?.status==='pending'||payment?.status==='paid') return null;
    if (!this.stock.enabled) return null;
    // A plain read: no stock lock and no fleet calls, so the gate answers at once.
    const review=await this.stock.reviewInitial(application.id,selections);
    if(!review) return null;
    const order=reviewedOrder(await priceApplication(this.applications,this.plans,this.settings,application,this.inventory,review.deviceCount),review);
    const short=gateShortLines(review.lines);
    return {lines:review.lines, order, fingerprint:reviewFingerprint(review,order), short:short.length>0, proposal:short.length ? proposeMix(review.lines) : []};
  }

  async execute(applicationId: string, applicationToken: string) {
    const application = await this.getApplication.resolve(
      applicationId,
      applicationToken,
    );
    const payment = await this.payments.findLatestForApplication(
      application.id,
    );
    const summary =
      (payment?.status === 'paid' || payment?.status === 'pending' ? payment.orderSummary : null) ??
      (await priceApplication(
        this.applications,
        this.plans,
        this.settings,
        application,
        this.inventory,
      ));

    return {
      status: true,
      message: 'success',
      data: {
        order: summary,
        stage: application.stage,
        payable: application.stage === 'payment' && summary.deviceCount > 0 && payment?.status !== 'paid',
        billingEmail: application.billingEmail,
        billingEmailVerified: application.billingEmailVerifiedAt !== null,
        payment: payment
          ? {
              reference: payment.reference,
              status: payment.status,
              paidAt: payment.paidAt?.toISOString() ?? null,
              problem: paymentProblem(payment),
            }
          : null,
      },
    };
  }
}

@Injectable()
export class CreateApplicationPaymentUseCase {
  private readonly logger = new Logger(CreateApplicationPaymentUseCase.name);

  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY)
    private readonly plans: M2mLicensePlanRepository,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY)
    private readonly payments: OnboardingPaymentRepository,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(ID_GENERATOR) private readonly idGenerator: IdGenerator,
    @Inject(BILLING_SETTINGS_REPOSITORY)
    private readonly settings: BillingSettingsRepository,
    @Inject(OrderQuotationService)
    private readonly quotations: OrderQuotationService,
    @Inject(OnboardingDeviceInventoryService)
    private readonly inventory?: OnboardingDeviceInventoryService,
    @Inject(DeviceStockWaitlistRepository) private readonly stockWaitlist?: DeviceStockWaitlistRepository,
    @Optional() @Inject(SignupDeviceOrders) private readonly signupOrders?: SignupDeviceOrders,
  ) {}

  async execute(
    input: {
      applicationId: string;
      applicationToken: string;
      redirectUrl?: string;
      expectedDeviceCount?: number;
      stockReview?: unknown;
    },
    options: { demo?: boolean } = {},
  ) {
    const demo = options.demo === true;
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );

    if (application.stage !== 'payment') {
      throw new ApplicationNotPayableError(
        `An application at the ${application.stage} stage cannot be paid for`,
      );
    }
    if (application.status !== 'approved') {
      throw new ApplicationNotPayableError('This application is closed and can no longer be paid for');
    }
    if (!demo) {
      // Verified here, not trusted from the form: this is the last point before money moves.
      if (!application.billingEmail || application.billingEmailVerifiedAt === null) {
        throw new BillingEmailNotVerifiedError();
      }
      if (!this.gateway.isConfigured()) {
        throw new PaymentProviderUnavailableError();
      }
    }

    if (input.stockReview !== undefined) {
      return this.startReviewedCheckout(application,input.stockReview,input.redirectUrl,demo);
    }

    const latest=await this.payments.findLatestForApplication(application.id);
    if (latest?.status==='pending' && latest.orderSummary?.deviceLines) {
      if (!latest.authorizationUrl) throw new ApplicationNotPayableError('A payment is in progress. Check its status before starting another.');
      return this.respond(latest.reference,latest.authorizationUrl,latest.provider,latest.orderSummary);
    }

    const summary = await priceApplication(
      this.applications,
      this.plans,
      this.settings,
      application,
      this.inventory,
    );
    if (summary.deviceCount === 0) {
      throw new ApplicationNotPayableError('No devices are available to pay for yet');
    }
    // Older checkout clients send no quantity; those that do get a stale-quote guard.
    if (input.expectedDeviceCount !== undefined && input.expectedDeviceCount !== summary.deviceCount) {
      throw new ApplicationNotPayableError('Available device quantity changed. Refresh and review the quotation before paying.');
    }

    if (await this.payments.findPaidForApplication(application.id)) {
      throw new ApplicationNotPayableError('This application is already paid');
    }

    const amountKobo = toKobo(summary.totalNgn);
    const quotation = await this.quotations.ensure(application, summary);
    const record = async (stockBacked = false) => {
      if (await this.payments.findPaidForApplication(application.id)) {
        throw new ApplicationNotPayableError('This application is already paid');
      }
      if (stockBacked) {
        const prior = await this.payments.findLatestForApplication(application.id);
        if (prior?.status === 'pending') {
          if (prior.authorizationUrl && prior.amountKobo === amountKobo && prior.planCode === summary.planCode
            && prior.deviceCount === summary.deviceCount) return { payment: prior, reused: true };
          throw new ApplicationNotPayableError('A payment is in progress. Check its status before starting another.');
        }
      }
      const reusable = await this.payments.findReusablePending(
        application.id, amountKobo, summary.planCode, new Date(Date.now() - PENDING_REUSE_WINDOW_MS),
      );
      if (reusable?.authorizationUrl && reusable.deviceCount === summary.deviceCount) {
        return { payment: reusable, reused: true };
      }
      return { payment: await this.recordPending(application,summary,amountKobo,quotation.id,demo?'demo':this.gateway.name), reused:false };
    };
    const {payment,reused}=await (this.stockWaitlist
      ? this.stockWaitlist.startInitialCheckout(application.id,summary.deviceCount,record) : record());
    if(reused) return this.respond(payment.reference,payment.authorizationUrl,payment.provider,summary);
    if (demo) {
      // The caller settles this row immediately; there is no checkout page.
      return this.respond(payment.reference, null, 'demo', summary);
    }
    const charge = await this.chargeOrDiscard(payment, input.redirectUrl, application.id);
    await this.payments.setAuthorizationUrl(payment.id, charge.authorizationUrl);

    this.logger.log(`onboarding_payment_started:${payment.reference}`);
    return this.respond(payment.reference, charge.authorizationUrl, charge.provider, summary);
  }

  private async startReviewedCheckout(application:StoredOnboardingApplication,input:unknown,redirectUrl:string|undefined,demo:boolean) {
    const stock=this.stockWaitlist;
    const raw=input as {fingerprint?:unknown; selections?:unknown}|null;
    if (!stock?.enabled || typeof raw?.fingerprint!=='string' || !/^[a-f0-9]{64}$/.test(raw.fingerprint)) {
      throw new ApplicationNotPayableError('Review your available devices before paying.');
    }
    const selections=parseStockSelections(raw.selections);
    const quoteFor=async (review:StockReview)=>reviewedOrder(
      await priceApplication(this.applications,this.plans,this.settings,application,this.inventory,review.deviceCount),review);
    const displayed=await stock.reviewInitial(application.id,selections);
    if(!displayed?.deviceCount) throw new ApplicationNotPayableError('Device stock changed. Review your selections before paying.');
    const summary=await quoteFor(displayed);
    if(reviewFingerprint(displayed,summary)!==raw.fingerprint) throw new ApplicationNotPayableError('Stock or pricing changed. Review the updated quotation before paying.');
    if(gateShortLines(displayed.lines).length) throw new ApplicationNotPayableError('Some of the devices you picked are no longer available. Choose another option before paying.');
    const amountKobo=toKobo(summary.totalNgn);
    const quotation=await this.quotations.ensure(application,summary);
    // Pay reserves each model's quantity, never units: units are claimed when the payment is confirmed.
    const orders=this.signupOrders?.enabled ? this.signupOrders : null;
    const payment=await stock.perApplication(application.id,async tx=>{
      if(await this.payments.findPaidForApplication(application.id) || (await this.payments.findLatestForApplication(application.id))?.status==='pending') {
        throw new ApplicationNotPayableError('A payment is already in progress. Refresh the order before paying.');
      }
      const pending=this.pendingRow(application,summary,amountKobo,quotation.id,demo?'demo':this.gateway.name);
      await stock.insertReviewedPayment(pending,tx);
      await orders?.reserve(tx,{
        applicationId:application.id, reference:pending.reference, email:pending.billingEmail, organisation:application.organizationName,
        pickupLocationId:application.fulfilment?.method==='pickup' ? application.fulfilment.pickupLocationId : null, amountKobo, deviceCount:summary.deviceCount,
        lines:(summary.deviceLines ?? []).filter(l=>l.modelId).map(l=>({modelId:l.modelId!,quantity:l.quantity})),
      });
      return pending;
    });
    if (demo) return this.respond(payment.reference,null,'demo',summary);
    // Initialisation can time out after the provider accepted the reference, so the hold stays until this attempt provably cannot pay.
    const charge=await this.initiateCharge({reference:payment.reference,amountKobo,customerEmail:payment.billingEmail,
      redirectUrl,metadata:{applicationId:application.id,kind:'onboarding'}});
    await this.payments.setAuthorizationUrl(payment.id,charge.authorizationUrl);
    await orders?.started(payment.reference);
    return this.respond(payment.reference,charge.authorizationUrl,charge.provider,summary);
  }

  private respond(
    reference: string,
    authorizationUrl: string | null,
    provider: string,
    order: OnboardingOrderSummary,
  ) {
    return {
      status: true,
      message: 'Payment initialised',
      data: { reference, authorizationUrl, provider, order },
    };
  }

  private async recordPending(
    application: StoredOnboardingApplication,
    summary: OnboardingOrderSummary,
    amountKobo: number,
    quotationId: string,
    provider: string,
  ): Promise<StoredOnboardingPayment> {
    const payment = this.pendingRow(application,summary,amountKobo,quotationId,provider);
    await this.payments.save(payment);
    return payment;
  }

  private pendingRow(application:StoredOnboardingApplication, summary:OnboardingOrderSummary, amountKobo:number, quotationId:string, provider:string):StoredOnboardingPayment {
    const now = new Date();
    return {
      id: this.idGenerator.generate(),
      applicationId: application.id,
      tenantId: application.tenantId,
      // Prefixed by application: no tenant exists yet, and the callback has to find the application.
      reference: `FPA-${application.reference}-${randomBytes(6).toString('hex')}`,
      provider,
      // From the summary, never the request: the client picks a plan, not a price.
      amountKobo,
      authorizationUrl: null,
      billingEmail: application.billingEmail ?? application.businessEmail,
      planCode: summary.planCode,
      deviceCount: summary.deviceCount,
      orderSummary: summary,
      quotationId,
      invoiceId: null,
      method: null,
      customerName: application.organizationName,
      note: null,
      autoReconciled: true,
      status: 'pending',
      paidAt: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  private async chargeOrDiscard(
    payment: StoredOnboardingPayment,
    redirectUrl: string | undefined,
    applicationId: string,
  ) {
    try {
      return await this.initiateCharge({
        reference: payment.reference,
        amountKobo: payment.amountKobo,
        customerEmail: payment.billingEmail,
        redirectUrl,
        metadata: { applicationId, kind: 'onboarding' },
      });
    } catch (error) {
      await this.payments.deleteUnstarted(payment.id);
      throw error;
    }
  }

  private async initiateCharge(request: ChargeRequest) {
    try {
      return await this.gateway.initiateCharge(request);
    } catch (error) {
      if (!(error instanceof PaymentGatewayError)) throw error;
      this.logger.warn(`onboarding_payment_refused:${request.reference}:${error.provider}:${error.message}`);
      throw new ChargeRefusedError();
    }
  }
}

function canSettle(status: OnboardingPaymentStatus, succeeded: boolean): boolean {
  return succeeded ? RETRYABLE_PAYMENT_STATUSES.includes(status) : status === 'pending';
}

@Injectable()
export class ConfirmApplicationPaymentUseCase {
  private readonly logger = new Logger(ConfirmApplicationPaymentUseCase.name);
  private readonly advancing = new Map<string, Promise<void>>();

  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY)
    private readonly payments: OnboardingPaymentRepository,
    @Inject(InvoiceIssuanceService)
    private readonly billing: InvoiceIssuanceService,
    @Inject(PlatformAlertPublisher)
    private readonly alerts: PlatformAlertPublisher,
    @Inject(DeviceStockWaitlistRepository) private readonly waitlist?: DeviceStockWaitlistRepository,
    @Optional() @Inject(OnboardingStockHoldService) private readonly holds?: OnboardingStockHoldService,
    @Optional() @Inject(SignupDeviceOrders) private readonly signupOrders?: SignupDeviceOrders,
  ) {}

  /** Acts on a callback the gateway already proved genuine. Idempotent: a retried callback never advances twice or counts as a second payment. */
  async execute(reference: string, succeeded: boolean, paid?: PaidAmount): Promise<void> {
    const payment = await this.payments.findByReference(reference);
    if (!payment) return;
    if (payment.status === 'paid') {
      const now = new Date();
      await this.signupOrders?.settle(reference, 'paid', 'sign-up payment confirmed');
      const allocated = payment.reference.startsWith('DSO-') || await this.allocate(payment);
      if (allocated && (await this.holds?.readyToAdvance(payment.applicationId, payment.reference) ?? true)) await this.advanceApplication(payment.applicationId, now);
      await this.billing.repair(payment, now);
      return;
    }
    const lines = this.holds?.paidLines(payment) ?? null;
    const legacyHold = !!payment.orderSummary?.deviceLines && !reference.startsWith('DSO-') && !lines;
    if (!canSettle(payment.status, succeeded)) return;

    if (!succeeded) {
      const failed = await this.payments.settlePending(payment.id, 'failed', null, {
        method: methodFromChannel(paid?.channel),
        autoReconciled: true,
      });
      if (failed && legacyHold) await this.waitlist?.releaseReviewedPayment(reference);
      if (failed) await this.signupOrders?.settle(reference, 'failed', 'sign-up payment failed');
      this.logger.warn(`onboarding_payment_failed:${reference}`);
      return;
    }

    if (!paidInFull(payment.amountKobo, paid)) {
      await this.recordMismatch(payment, paid);
      return;
    }

    if (legacyHold && payment.status==='failed') {
      await this.recordMismatch(payment,paid,undefined,true);
      return;
    }

    // A paid row with an order summary was charged for the whole order, so anything after it is a duplicate.
    const earlier = await this.payments.findPaidForApplication(payment.applicationId);
    if (earlier?.orderSummary) {
      await this.recordMismatch(payment, paid, earlier.reference);
      return;
    }

    if (payment.refundPendingAt) {
      await this.payments.flagForReview(payment.id, 'review: charge succeeded during refund');
      this.logger.error(`onboarding_payment_settle_skipped_refund_in_flight:${reference}`);
      return;
    }

    if (legacyHold) {
      const valid = payment.status==='pending' && await this.waitlist?.validateReviewedPayment(reference,payment.deviceCount);
      if (!valid) {
        if (payment.status!=='mismatch') await this.recordMismatch(payment,paid,undefined,true);
        return;
      }
    }

    const now = new Date();
    const settled = await this.payments.settlePending(payment.id, 'paid', now, {
      method: methodFromChannel(paid?.channel) ?? 'other',
      autoReconciled: true,
      pendingOnly: legacyHold,
    });
    if (!settled) return;
    await this.signupOrders?.settle(reference, 'paid', 'sign-up payment confirmed');
    const allocated = payment.reference.startsWith('DSO-') || await this.allocate(payment);
    if (allocated && (await this.holds?.readyToAdvance(payment.applicationId, payment.reference) ?? true)) await this.advanceApplication(payment.applicationId, now);
    await this.billing.paymentReceived(payment, now);
    this.logger.log(`onboarding_payment_confirmed:${reference}`);
  }

  /** Claims units after the money is in. An allocation error leaves the payment paid and is retried on the next confirmation or verify. */
  private async allocate(payment: StoredOnboardingPayment): Promise<boolean> {
    const holds = this.holds;
    const lines = holds?.paidLines(payment);
    if (!lines || !holds?.enabled) {
      await this.waitlist?.markInitialPaid(payment.applicationId, payment.deviceCount);
      return true;
    }
    return orFallback(
      async () => {
        const result = await holds.allocate(payment, lines);
        const short = result.shortfalls.reduce((n, s) => n + s.short, 0);
        if (result.fresh) this.logger.log(`onboarding_stock_allocated:${payment.reference}:${result.allocated}:short=${short}`);
        return true;
      },
      false,
      (error) => this.logger.error(`onboarding_stock_allocation_failed:${payment.reference}:${errorMessage(error)}`),
    );
  }

  private async recordMismatch(
    payment: StoredOnboardingPayment,
    paid?: PaidAmount,
    duplicateOf?: string,
    reservationEnded = false,
  ): Promise<void> {
    const settled = await this.payments.settlePending(payment.id, 'mismatch', null, {
      method: methodFromChannel(paid?.channel),
      autoReconciled: false,
      receivedAmountKobo: paid?.amountKobo ?? null,
      receivedCurrency: paid?.currency?.toUpperCase() ?? null,
      ...(reservationEnded ? { includeReleasedAttempt: true } : {}),
    });
    if (!settled) return;
    if (payment.orderSummary?.deviceLines && !payment.reference.startsWith('DSO-') && !this.holds?.paidLines(payment)) await this.waitlist?.releaseReviewedPayment(payment.reference);
    await this.signupOrders?.settle(payment.reference, 'failed', duplicateOf ? 'duplicate sign-up payment' : 'sign-up payment amount did not match');
    this.logger.error(
      `onboarding_payment_mismatch:${payment.reference}:expected=${payment.amountKobo}:paid=${paid?.amountKobo ?? 'unknown'}:${paid?.currency ?? 'unknown'}:duplicate_of=${duplicateOf ?? 'none'}`,
    );
    await this.alerts.raise({
      alertType: 'billing_alerts',
      severity: 'high',
      subject: reservationEnded ? 'Onboarding payment after stock became unavailable' : duplicateOf
        ? `Duplicate onboarding payment (${payment.reference})`
        : `Onboarding payment amount mismatch (${payment.reference})`,
      body: reservationEnded ? `Payment ${payment.reference} settled without a valid reservation. Review for a refund; no devices were released to the applicant.` : duplicateOf
        ? `The application was already paid by ${duplicateOf}, so this second payment of ${formatKobo(paid?.amountKobo ?? null, paid?.currency)} was not accepted. Review it for a refund on the application page.`
        : `Expected ${formatKobo(payment.amountKobo, 'NGN')} but the provider reported ${formatKobo(paid?.amountKobo ?? null, paid?.currency)}. The applicant is waiting at the payment step. Review the payment on the application page.`,
      context: {
        applicationId: payment.applicationId,
        reference: payment.reference,
        duplicateOf: duplicateOf ?? null,
        expectedKobo: payment.amountKobo,
        paidKobo: paid?.amountKobo ?? null,
        currency: paid?.currency ?? null,
      },
    });
  }

  private advanceApplication(applicationId: string, now: Date): Promise<void> {
    const running = this.advancing.get(applicationId);
    if (running) return running;
    const run = this.advance(applicationId, now).finally(() =>
      this.advancing.delete(applicationId),
    );
    this.advancing.set(applicationId, run);
    return run;
  }

  private async advance(applicationId: string, now: Date) {
    const application = await this.applications.findById(applicationId);
    if (application?.stage !== 'payment') return;

    assertStageAdvance(application.stage, 'installation_scheduling');
    await this.applications.save({
      ...application,
      stage: 'installation_scheduling',
      updatedAt: now,
    });
  }
}

function formatKobo(kobo: number | null, currency?: string | null): string {
  if (kobo === null) return 'an unknown amount';
  return `${(kobo / 100).toFixed(2)} ${currency?.toUpperCase() || 'NGN'}`;
}

export function paidInFull(expectedKobo: number, paid?: PaidAmount): boolean {
  return (
    paid?.amountKobo === expectedKobo &&
    paid.currency?.toUpperCase() === PAID_CURRENCY
  );
}

async function priceApplication(
  applications: OnboardingApplicationRepository,
  plans: M2mLicensePlanRepository,
  settings: BillingSettingsRepository,
  application: StoredOnboardingApplication,
  inventory?: OnboardingDeviceInventoryService,
  reviewedDeviceCount?: number,
): Promise<OnboardingOrderSummary> {
  if (!application.m2mPlanCode) {
    throw new ApplicationNotPayableError('No M2M licence plan was chosen');
  }

  const plan = await plans.findByCode(application.m2mPlanCode);
  if (!plan) {
    throw new ApplicationNotPayableError(
      'The chosen M2M licence plan is no longer available',
    );
  }
  if (!cycleTerms(plan, application.billingCycle)) {
    throw new ApplicationNotPayableError(`The chosen M2M licence plan is no longer sold ${application.billingCycle === 'monthly' ? 'monthly' : 'annually'}`);
  }

  const requested = requestedDeviceCount(
    await applications.findDeviceRequestsByApplicationId(application.id),
  );
  if (requested === 0) {
    throw new ApplicationNotPayableError('No devices were requested');
  }
  const deviceCount = reviewedDeviceCount ?? (inventory ? await inventory.checkoutQuantity(application.tenantId, requested, application.id) : requested);

  const stored = await settings.getAll();
  const order = buildOrderSummary(
    plan as StoredM2mLicensePlan,
    deviceCount,
    requiredInstallationFee(application.applicantType, installationFeesFrom(stored)),
    requiredTrackingDevicePrice(stored),
    await loadTaxRateBp(settings),
    deviceCount > 0 && application.telecomMasterNumberType === 'new' ? requirePrice(telecomMasterSimNgnFrom(stored), 'The Telecom Master SIM price') : 0,
    application.billingCycle,
  );
  return deviceCount < requested ? { ...order, requestedDeviceCount: requested } : order;
}
