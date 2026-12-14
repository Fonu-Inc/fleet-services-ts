import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { attempt, errorMessage, orFallback } from '@shared/errors';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  BILLING_SETTINGS_REPOSITORY,
  type BillingSettingsRepository,
} from '@auth/onboarding/domain/billing-settings.repository';
import { addDaysToDate, lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { renewalLeadDaysFor, standingTerms } from '@auth/onboarding/domain/billing-cycle';
import {
  INVOICE_REPOSITORY,
  type InvoiceRepository,
  type InvoiceWithLines,
  type StoredInvoiceLine,
} from '@auth/onboarding/domain/invoice.repository';
import {
  LICENCE_PERIOD_REPOSITORY,
  RENEWAL_FACTS_READER,
  type LicencePeriodRepository,
  type PurchaseSeed,
  type RenewalFacts,
  type RenewalFactsReader,
  type StoredLicencePeriod,
} from '@auth/onboarding/domain/licence-period.repository';
import {
  billableDeviceCount,
  priceRenewal,
  renewalDueDate,
  renewalLineName,
  seedPeriodDates,
  type RenewalPricing,
  withinLeadWindow,
} from '@auth/onboarding/domain/licence-renewal';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
  type StoredM2mLicensePlan,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  ONBOARDING_PAYMENT_REPOSITORY,
  type OnboardingPaymentRepository,
} from '@auth/onboarding/domain/onboarding-payment.repository';
import {
  INVOICE_NUMBER_ALLOCATOR,
  type InvoiceNumberAllocator,
} from '@auth/onboarding/domain/ports/invoice-number.port';
import { koboToNgn } from '@auth/onboarding/domain/quotation-totals';
import { EnforcementNoticeService } from '../../../../enforcement-notice.service';
import {
  ENFORCEMENT_SETTINGS_REPOSITORY,
  type EnforcementSettingsRepository,
} from '../../../../enforcement-settings.repository';
import { RenewalAudit } from '../../../../renewal-audit';
import {
  SUBSCRIPTION_LIFECYCLE_REPOSITORY,
  type SubscriptionLifecycleRepository,
} from '../../../../subscription-lifecycle.repository';
import { SubscriptionNoticeService } from '../../../../subscription-notice.service';
import { LICENCE_GRACE_DAYS } from '@auth/onboarding/domain/subscription-lifecycle';
import { loadTaxRateBp } from '../use-cases/support/billing-terms';

export type RenewalRunSummary = {
  seeded: number;
  cancelled: number;
  repriced: number;
  issued: number;
  failed: number;
};

function renewalLine(invoice: InvoiceWithLines): StoredInvoiceLine | undefined {
  return invoice.lines.find((line) => line.kind === 'plan' && line.isRenewal);
}

@Injectable()
export class RenewalInvoiceService {
  private readonly logger = new Logger(RenewalInvoiceService.name);
  private readonly blockedReported = new Set<string>();

  constructor(
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(RENEWAL_FACTS_READER) private readonly facts: RenewalFactsReader,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly payments: OnboardingPaymentRepository,
    @Inject(BILLING_SETTINGS_REPOSITORY) private readonly billingSettings: BillingSettingsRepository,
    @Inject(ENFORCEMENT_SETTINGS_REPOSITORY) private readonly settings: EnforcementSettingsRepository,
    @Inject(INVOICE_NUMBER_ALLOCATOR) private readonly numbers: InvoiceNumberAllocator,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(EnforcementNoticeService) private readonly notices: EnforcementNoticeService,
    @Inject(RenewalAudit) private readonly audit: RenewalAudit,
    @Optional()
    @Inject(SUBSCRIPTION_LIFECYCLE_REPOSITORY)
    private readonly lifecycle?: SubscriptionLifecycleRepository,
    @Optional() @Inject(SubscriptionNoticeService) private readonly receipts?: SubscriptionNoticeService,
  ) {}

  async run(now: Date = new Date()): Promise<RenewalRunSummary> {
    const today = lagosDate(now);
    const summary: RenewalRunSummary = { seeded: 0, cancelled: 0, repriced: 0, issued: 0, failed: 0 };
    summary.seeded = await this.step('seed', 0, () => this.seedPeriods(today));
    summary.cancelled = await this.step('cancel', 0, () => this.cancelInvalid());
    summary.repriced = await this.step('reprice', 0, () => this.repriceOpen(today));
    await this.step('notices', undefined, () => this.resendNotices(today));
    await this.step('expire', undefined, () => this.periods.expireBefore(today));
    const issued = await this.step('issue', { issued: 0, failed: 0 }, () => this.issueDue(today, now));
    return { ...summary, ...issued };
  }

  async seedPeriods(today: string): Promise<number> {
    return this.countDone(
      await this.periods.purchaseSeeds(),
      (seed) => `renewal_seed_failed:${seed.tenantId}`,
      (seed) => this.seedPeriod(seed, today),
    );
  }

  async cancelInvalid(): Promise<number> {
    return this.countDone(
      await this.invoices.listOpenRenewals(),
      (invoice) => `renewal_cancel_failed:${invoice.number}`,
      (invoice) => this.cancelIfInvalid(invoice),
    );
  }

  async repriceOpen(today: string): Promise<number> {
    const open = (await this.invoices.listOpenRenewals()).filter((invoice) => today < invoice.dueDate);
    return this.countDone(
      open,
      (invoice) => `renewal_reprice_failed:${invoice.number}`,
      (invoice) => this.repriceIfChanged(invoice),
    );
  }

  async resendNotices(today: string): Promise<void> {
    for (const invoice of await this.invoices.listOpenRenewals()) {
      if (today > invoice.dueDate || !invoice.tenantId) continue;
      const period = await this.periods.findByRenewalInvoiceId(invoice.id);
      if (!period) continue;
      await this.notify(invoice, period.periodEnd);
    }
  }

  async issueDue(today: string, now: Date): Promise<{ issued: number; failed: number }> {
    const settings = await this.settings.get();
    const due = await this.periods.listDue(addDaysToDate(today, settings.renewalLeadDays));
    let issued = 0;
    let failed = 0;
    for (const period of due) {
      const result = await attempt(() => this.issueFor(period, now, today, settings.renewalLeadDays));
      if (result.ok) {
        if (result.value) issued += 1;
        continue;
      }
      failed += 1;
      this.logger.error(`renewal_issue_failed:${period.tenantId}:${errorMessage(result.error)}`);
    }
    return { issued, failed };
  }

  private async seedPeriod(seed: PurchaseSeed, today: string): Promise<boolean> {
    const dates = seedPeriodDates(seed, today);
    const period = {
      tenantId: seed.tenantId,
      applicationId: seed.applicationId,
      planCode: seed.planCode,
      deviceCount: seed.quantity,
      ...dates,
    };
    if (!(await this.periods.insertSeeded(period))) return false;
    if (dates.origin === 'purchase') await this.receipts?.licenceActivated(period);
    return true;
  }

  /** Runs `work` for each item, logging failures, and counts the items it reports as done. */
  private async countDone<T>(
    items: readonly T[],
    failure: (item: T) => string,
    work: (item: T) => Promise<boolean>,
  ): Promise<number> {
    let done = 0;
    for (const item of items) {
      const ok = await orFallback(() => work(item), false, (error) =>
        this.logger.error(`${failure(item)}:${errorMessage(error)}`),
      );
      if (ok) done += 1;
    }
    return done;
  }

  private step<T>(name: string, fallback: T, work: () => Promise<T>): Promise<T> {
    return orFallback(work, fallback, (error) => this.logger.error(`renewal_${name}_failed:${errorMessage(error)}`));
  }

  private async hasLivePayment(invoiceId: string): Promise<boolean> {
    const payments = await this.payments.findByInvoiceId(invoiceId);
    return payments.some((payment) => payment.status === 'pending' || payment.status === 'paid');
  }

  private async cancelIfInvalid(invoice: InvoiceWithLines): Promise<boolean> {
    const period = await this.periods.findByRenewalInvoiceId(invoice.id);
    if (!period || period.status === 'renewed') return false;
    const facts = await this.facts.facts(period.tenantId, period.applicationId);
    const reason = await this.invalidReason(period, facts);
    if (!reason) return false;
    if (await this.hasLivePayment(invoice.id)) {
      await this.reportBlocked(invoice, reason);
      return false;
    }
    if (!(await this.invoices.cancelRenewal(invoice.id))) return false;
    if (reason === 'terminated') await this.periods.end(period.id);
    else await this.periods.release(period.id, facts?.applicationPlanCode ?? period.planCode);
    await this.audit.cancelled({ invoiceId: invoice.id, number: invoice.number, reason });
    return true;
  }

  private async invalidReason(
    period: StoredLicencePeriod,
    facts: RenewalFacts | null,
  ): Promise<'terminated' | 'plan_changed' | null> {
    if (!facts || facts.terminated) return 'terminated';
    const planChanged = facts.applicationPlanCode !== null && facts.applicationPlanCode !== period.planCode;
    if (planChanged || !(await this.plans.findByCode(period.planCode))) return 'plan_changed';
    return null;
  }

  private async reportBlocked(invoice: InvoiceWithLines, reason: string): Promise<void> {
    if (this.blockedReported.has(invoice.id)) return;
    this.blockedReported.add(invoice.id);
    await this.audit.cancelBlocked({ invoiceId: invoice.id, number: invoice.number, reason });
  }

  private async repriceIfChanged(invoice: InvoiceWithLines): Promise<boolean> {
    const line = renewalLine(invoice);
    const period = await this.periods.findByRenewalInvoiceId(invoice.id);
    if (!line?.planCode || !period || (await this.hasLivePayment(invoice.id))) return false;
    const facts = await this.facts.facts(period.tenantId, period.applicationId);
    const plan = await this.plans.findByCode(line.planCode);
    if (!facts || !plan) return false;

    const taxRateBp = await loadTaxRateBp(this.billingSettings);
    const terms = standingTerms(plan, facts.billingCycle);
    const pricing = priceRenewal(
      { perDeviceRenewalNgn: await this.agreedPerDeviceNgn(period.tenantId, plan.code, terms.renewalPerDeviceNgn) },
      billableDeviceCount(period.deviceCount, facts.fleetDeviceCount),
      taxRateBp,
    );
    if (!this.differs(invoice, line, pricing)) return false;
    const { totals } = pricing;
    const updated = await this.invoices.updateRenewalAmounts(invoice.id, {
      quantity: pricing.deviceCount,
      unitPriceKobo: pricing.unitPriceKobo,
      subtotalKobo: totals.subtotalKobo,
      taxRateBp,
      taxKobo: totals.taxKobo,
      totalKobo: totals.totalKobo,
    });
    if (!updated) return false;
    await this.audit.repriced({
      invoiceId: invoice.id,
      number: invoice.number,
      fromNgn: koboToNgn(invoice.totalKobo),
      toNgn: koboToNgn(totals.totalKobo),
      deviceCount: pricing.deviceCount,
    });
    return true;
  }

  private differs(invoice: InvoiceWithLines, line: StoredInvoiceLine, pricing: RenewalPricing): boolean {
    return (
      line.quantity !== pricing.deviceCount ||
      line.unitPriceKobo !== pricing.unitPriceKobo ||
      invoice.totalKobo !== pricing.totals.totalKobo ||
      invoice.taxKobo !== pricing.totals.taxKobo
    );
  }

  private async issueFor(
    period: StoredLicencePeriod,
    now: Date,
    today: string,
    leadDays: number,
  ): Promise<boolean> {
    if (period.tenantId === SYSTEM_TENANT_ID) return false;
    const facts = await this.facts.facts(period.tenantId, period.applicationId);
    if (!facts || facts.terminated || !facts.hasUser) return false;
    if (!withinLeadWindow(period.periodEnd, today, renewalLeadDaysFor(facts.billingCycle, leadDays))) return false;

    const planCode = facts.applicationPlanCode ?? period.planCode;
    const plan = await this.plans.findByCode(planCode);
    if (!plan) {
      this.logger.warn(`renewal_plan_missing:${period.tenantId}:${planCode}`);
      return false;
    }
    const email = facts.billingEmail ?? facts.adminEmail;
    if (!email) {
      this.logger.warn(`renewal_no_contact:${period.tenantId}`);
      return false;
    }
    const deviceCount = billableDeviceCount(period.deviceCount, facts.fleetDeviceCount);
    if (deviceCount <= 0) return false;

    const taxRateBp = await loadTaxRateBp(this.billingSettings);
    const terms = standingTerms(plan, facts.billingCycle);
    const perDeviceRenewalNgn = await this.agreedPerDeviceNgn(period.tenantId, planCode, terms.renewalPerDeviceNgn);
    const pricing = priceRenewal({ perDeviceRenewalNgn }, deviceCount, taxRateBp);
    if (pricing.totals.totalKobo <= 0) {
      this.logger.warn(`renewal_zero_total:${period.tenantId}`);
      return false;
    }
    if (planCode !== period.planCode) await this.periods.release(period.id, planCode);

    const invoice = await this.build({ period, facts, plan, validityDays: terms.validityDays, email, pricing, taxRateBp, now });
    const result = await this.invoices.createRenewal(invoice, period.id);
    if (!result.created) return false;

    await this.audit.issued({
      invoiceId: invoice.id,
      number: invoice.number,
      tenantId: period.tenantId,
      periodId: period.id,
      periodEnd: period.periodEnd,
      deviceCount,
      totalNgn: koboToNgn(invoice.totalKobo),
    });
    await this.notify(invoice, period.periodEnd);
    return true;
  }

  /** A tenant keeps the price it agreed to while a price increase waits for its acceptance. */
  private async agreedPerDeviceNgn(tenantId: string, planCode: string, currentNgn: number): Promise<number> {
    const pending = await this.lifecycle?.pendingPriceChange(tenantId, planCode);
    return pending ? pending.oldPerDeviceNgn : currentNgn;
  }

  private async build(input: {
    period: StoredLicencePeriod;
    facts: RenewalFacts;
    plan: StoredM2mLicensePlan;
    validityDays: number;
    email: string;
    pricing: RenewalPricing;
    taxRateBp: number;
    now: Date;
  }): Promise<InvoiceWithLines> {
    const { period, facts, plan, pricing, now } = input;
    const allocated = await this.numbers.next(now);
    const issueDate = lagosDate(now);
    const id = this.ids.generate();
    return {
      id,
      number: allocated.number,
      prefix: allocated.prefix,
      year: allocated.year,
      sequence: allocated.sequence,
      quotationId: null,
      applicationId: period.applicationId,
      tenantId: period.tenantId,
      customerName: facts.customerName,
      customerType: facts.customerType,
      billingEmail: input.email,
      status: 'issued',
      issueDate,
      dueDate: renewalDueDate(period.periodEnd, issueDate),
      subtotalKobo: pricing.totals.subtotalKobo,
      discountKobo: 0,
      taxRateBp: input.taxRateBp,
      taxKobo: pricing.totals.taxKobo,
      totalKobo: pricing.totals.totalKobo,
      amountPaidKobo: 0,
      emailedAt: null,
      createdAt: now,
      updatedAt: now,
      lines: [
        {
          id: this.ids.generate(),
          invoiceId: id,
          position: 0,
          kind: 'plan',
          planCode: plan.code,
          name: renewalLineName(plan.name),
          description: null,
          quantity: pricing.deviceCount,
          unitPriceKobo: pricing.unitPriceKobo,
          validityDays: input.validityDays,
          components: plan.components,
          isRenewal: true,
        },
      ],
    };
  }

  private async notify(invoice: InvoiceWithLines, periodEnd: string): Promise<void> {
    const tenantId = invoice.tenantId;
    if (!tenantId) return;
    const outcome = await orFallback(
      () =>
        this.notices.sendRenewalIssued({
          tenantId,
          invoiceNumber: invoice.number,
          periodEnd,
          dueDate: invoice.dueDate,
          totalKobo: invoice.totalKobo,
          graceDays: LICENCE_GRACE_DAYS,
        }),
      null,
      (error) => this.logger.warn(`renewal_notice_error:${invoice.number}:${errorMessage(error)}`),
    );
    if (outcome === 'no_contact' || outcome === 'failed') {
      this.logger.warn(`renewal_notice_${outcome}:${invoice.number}`);
    }
  }
}
