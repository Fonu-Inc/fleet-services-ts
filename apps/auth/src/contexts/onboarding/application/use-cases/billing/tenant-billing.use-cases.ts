import { Inject, Injectable, Optional } from '@nestjs/common';
import { BillingNotFoundError, BillingValidationError } from '@auth/onboarding/domain/billing-errors';
import { clampPage } from '@auth/onboarding/domain/billing-pricing';
import { daysBetween } from '@auth/onboarding/domain/enforcement-stage';
import { lagosDate } from '@auth/onboarding/domain/invoice-dates';
import {
  INVOICE_REPOSITORY,
  TENANT_INVOICE_STATES,
  type InvoiceRepository,
  type TenantInvoiceState,
} from '@auth/onboarding/domain/invoice.repository';
import {
  ONBOARDING_PAYMENT_REPOSITORY,
  type OnboardingPaymentRepository,
} from '@auth/onboarding/domain/onboarding-payment.repository';
import {
  LICENCE_PERIOD_REPOSITORY,
  RENEWAL_FACTS_READER,
  type LicencePeriodRepository,
  type RenewalFactsReader,
} from '@auth/onboarding/domain/licence-period.repository';
import { standingTerms, storedBillingCycle } from '@auth/onboarding/domain/billing-cycle';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import { koboToNgn } from '@auth/onboarding/domain/quotation-totals';
import {
  ENFORCEMENT_SETTINGS_REPOSITORY,
  type EnforcementSettingsRepository,
} from '../../../../../enforcement-settings.repository';
import {
  TENANT_FIELD_ACTIVITY_READER,
  type TenantFieldActivityReader,
} from '@auth/onboarding/domain/tenant-field-activity.reader';
import { success } from './billing-views';
import {
  SUBSCRIPTION_LIFECYCLE_REPOSITORY,
  type SubscriptionLifecycleRepository,
} from '../../../../../subscription-lifecycle.repository';
import { tenantInvoiceDetailView, tenantInvoiceView } from './tenant-invoice-views';

export type TenantInvoiceScope = 'open' | 'paid' | 'all';

export type ListTenantInvoicesInput = {
  status?: TenantInvoiceScope | TenantInvoiceState;
  q?: string;
  page?: number;
  pageSize?: number;
};

const INVOICE_SCOPES: readonly TenantInvoiceScope[] = ['open', 'paid', 'all'];

function resolveStatus(status: ListTenantInvoicesInput['status']) {
  const state = TENANT_INVOICE_STATES.find((candidate) => candidate === status);
  if (state) return { scope: 'all' as const, state };
  if (status === undefined) return { scope: 'all' as const, state: undefined };
  const scope = INVOICE_SCOPES.find((candidate) => candidate === status);
  if (!scope) {
    const allowed = [...INVOICE_SCOPES, ...TENANT_INVOICE_STATES].join(', ');
    throw new BillingValidationError('status', `status is not one of: ${allowed}`);
  }
  return { scope, state: undefined };
}

@Injectable()
export class ListTenantInvoicesUseCase {
  constructor(
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(ENFORCEMENT_SETTINGS_REPOSITORY) private readonly settings: EnforcementSettingsRepository,
  ) {}

  async execute(tenantId: string, input: ListTenantInvoicesInput, now = new Date()) {
    const paging = clampPage(input.page, input.pageSize);
    const today = lagosDate(now);
    const [{ graceDays }, page] = await Promise.all([
      this.settings.get(),
      this.invoices.listForTenant({
        tenantId,
        ...resolveStatus(input.status),
        q: input.q?.trim() || undefined,
        today,
        page: paging.page,
        limit: paging.limit,
      }),
    ]);
    const periods = await this.periods.periodsForInvoices(page.items.map((row) => row.invoice.id));
    return success({
      items: page.items.map((row) =>
        tenantInvoiceView(row.invoice, {
          isRenewal: row.isRenewal,
          periodEnd: periods.get(row.invoice.id)?.periodEnd ?? null,
          deviceCount: periods.get(row.invoice.id)?.deviceCount,
          graceDays,
          today,
          plan: row.plan,
          quotationNumber: row.quotationNumber,
        }),
      ),
      openTotalNgn: koboToNgn(page.openTotalKobo),
      nextDueDate: page.nextDueDate,
      total: page.total,
      page: paging.page,
      pageSize: paging.limit,
    });
  }
}

@Injectable()
export class GetTenantInvoiceUseCase {
  constructor(
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY) private readonly payments: OnboardingPaymentRepository,
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(ENFORCEMENT_SETTINGS_REPOSITORY) private readonly settings: EnforcementSettingsRepository,
  ) {}

  async execute(tenantId: string, invoiceId: string, now = new Date()) {
    const invoice = await this.invoices.findForTenant(tenantId, invoiceId);
    if (!invoice) throw new BillingNotFoundError('Invoice not found');
    const [periods, { graceDays }, quotationNumber, payments] = await Promise.all([
      this.periods.periodsForInvoices([invoice.id]),
      this.settings.get(),
      this.invoices.findQuotationNumber(invoice.id),
      this.successfulPayments(invoice.id, invoice.quotationId),
    ]);
    return success(
      tenantInvoiceDetailView(
        invoice,
        {
          isRenewal: invoice.isRenewal,
          periodEnd: periods.get(invoice.id)?.periodEnd ?? null,
          deviceCount: periods.get(invoice.id)?.deviceCount,
          graceDays,
          today: lagosDate(now),
          quotationNumber,
        },
        payments,
      ),
    );
  }

  private async successfulPayments(invoiceId: string, quotationId: string | null) {
    const [linked, quoted] = await Promise.all([
      this.payments.findByInvoiceId(invoiceId),
      quotationId ? this.payments.findByQuotationId(quotationId) : [],
    ]);
    const unique = new Map([...linked, ...quoted].map((payment) => [payment.id, payment]));
    return [...unique.values()]
      .filter((payment) => payment.status === 'paid')
      .sort((a, b) => (a.paidAt?.getTime() ?? 0) - (b.paidAt?.getTime() ?? 0));
  }
}

@Injectable()
export class GetTenantLicenceUseCase {
  constructor(
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(INVOICE_REPOSITORY) private readonly invoices: InvoiceRepository,
    @Inject(TENANT_FIELD_ACTIVITY_READER) private readonly usage: TenantFieldActivityReader,
    @Inject(RENEWAL_FACTS_READER) private readonly facts: RenewalFactsReader,
    @Optional()
    @Inject(SUBSCRIPTION_LIFECYCLE_REPOSITORY)
    private readonly lifecycle?: SubscriptionLifecycleRepository,
  ) {}

  async execute(tenantId: string, now = new Date()) {
    const period = await this.periods.findActiveByTenant(tenantId);
    if (!period) return success(null);
    const [plan, invoice, usage, facts, pending] = await Promise.all([
      this.plans.findByCode(period.planCode),
      this.invoices.findLatestPaidPlanInvoice(tenantId),
      this.usage.usageCounts(tenantId),
      this.facts.facts(tenantId, period.applicationId),
      this.lifecycle?.pendingPriceChange(tenantId, period.planCode),
    ]);
    const line = invoice?.lines.find((candidate) => candidate.kind === 'plan');
    return success({
      planCode: period.planCode,
      planName: plan?.name ?? period.planCode,
      deviceCount: period.deviceCount,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      paidAt: period.paidAt?.toISOString() ?? null,
      daysLeft: Math.max(0, daysBetween(lagosDate(now), period.periodEnd)),
      status: period.status,
      renewalInvoiceId: period.renewalInvoiceId,
      pricePerDeviceNgn: line ? koboToNgn(line.unitPriceKobo) : null,
      renewalPricePerDeviceNgn:
        pending?.oldPerDeviceNgn ?? (plan ? standingTerms(plan, storedBillingCycle(facts?.billingCycle)).renewalPerDeviceNgn : null),
      totalPaidNgn: invoice ? koboToNgn(invoice.amountPaidKobo) : null,
      validityDays: line?.validityDays ?? plan?.validityDays ?? null,
      invoiceNumber: invoice?.number ?? null,
      devicesInUse: usage?.devices ?? null,
      vehiclesInUse: usage?.vehicles ?? null,
      simsInUse: usage?.sims ?? null,
    });
  }
}
