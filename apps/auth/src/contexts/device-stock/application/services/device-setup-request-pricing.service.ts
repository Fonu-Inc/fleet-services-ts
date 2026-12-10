import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { buildSetupRequestCharges, type DeviceSetupRequestCharges } from '@shared/devices';
import {
  BILLING_SETTINGS_REPOSITORY,
  type BillingSettingsRepository,
} from '@auth/onboarding/domain/billing-settings.repository';
import {
  LICENCE_PERIOD_REPOSITORY,
  RENEWAL_FACTS_READER,
  type LicencePeriodRepository,
  type RenewalFactsReader,
} from '@auth/onboarding/domain/licence-period.repository';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OnboardingApplicantType } from '@auth/onboarding/domain/onboarding-application.repository';
import { addDaysToDate, lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { installationFeeFor, toKobo } from '@auth/onboarding/domain/onboarding-order';
import { standingTerms, storedBillingCycle } from '@auth/onboarding/domain/billing-cycle';
import { loadInstallationFees } from '@auth/onboarding/application/use-cases/support/installation-fees';
import { INVOICE_NUMBER_ALLOCATOR, type InvoiceNumberAllocator } from '@auth/onboarding/domain/ports/invoice-number.port';

export const FIRST_M2M_PLAN_REQUIRED = 'FIRST_M2M_PLAN_REQUIRED';

export type StockPurchasePayment = {
  tenantId: string;
  reference: string;
  provider: string;
  amountKobo: number;
  quantity: number;
  paidAt: Date;
  email: string;
  organisation: string;
};

type FirstPurchaseSource = {
  id: string;
  plan_code: string;
  customer_type: OnboardingApplicantType;
  billing_cycle: string;
};

export class DeviceSetupRequestUnpricedError extends Error {
  constructor(reason: string, readonly code?: string) {
    super(`This device request cannot be priced: ${reason}`);
    this.name = 'DeviceSetupRequestUnpricedError';
  }
}

/**
 * Prices extra devices the way onboarding prices an order: the tenant's
 * licence plan year-1 price plus the installation fee for their customer type,
 * per device. No tax line, matching the stated formula.
 */
@Injectable()
export class DeviceSetupRequestPricingService {
  constructor(
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(RENEWAL_FACTS_READER) private readonly facts: RenewalFactsReader,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(BILLING_SETTINGS_REPOSITORY) private readonly settings: BillingSettingsRepository,
    @Inject(INVOICE_NUMBER_ALLOCATOR) private readonly numbers: InvoiceNumberAllocator,
  ) {}

  async chargesFor(
    tenantId: string, quantity: number, tx?: EntityManager, confirmedPlanCode?: string,
  ): Promise<DeviceSetupRequestCharges> {
    const period = await this.periods.findActiveByTenant(tenantId, lagosDate(new Date()));
    const first = !period && tx ? await this.firstPurchaseSource(tx, tenantId, confirmedPlanCode) : null;
    const planCode = period?.planCode ?? first?.plan_code;
    if (confirmedPlanCode && planCode && confirmedPlanCode !== planCode) {
      throw new DeviceSetupRequestUnpricedError('the tenant already selected a different M2M licence plan');
    }
    if (!planCode) throw new DeviceSetupRequestUnpricedError('the tenant has no active licence plan');

    const [plan, facts, fees] = await Promise.all([
      this.plans.findByCode(planCode),
      period ? this.facts.facts(tenantId, period.applicationId) : null,
      loadInstallationFees(this.settings),
    ]);
    const customerType = facts?.customerType ?? first?.customer_type;
    if (!plan || (!period && (!plan.isActive || plan.validityDays <= 0))) throw new DeviceSetupRequestUnpricedError(`licence plan ${planCode} is unavailable`);
    if (!customerType) throw new DeviceSetupRequestUnpricedError("the tenant's customer type is unknown");

    const charges = buildSetupRequestCharges({
      planCode: plan.code,
      planName: plan.name,
      quantity,
      licencePerDeviceKobo: toKobo(standingTerms(plan, storedBillingCycle(facts?.billingCycle ?? first?.billing_cycle)).firstPerDeviceNgn),
      installationPerDeviceKobo: toKobo(installationFeeFor(customerType, fees)),
    });
    if (!(charges.totalKobo > 0)) throw new DeviceSetupRequestUnpricedError('the prices come to nothing');
    return charges;
  }
  private async firstPurchaseSource(tx: EntityManager, tenantId: string, confirmedPlanCode?: string) {
    const [blocked] = await tx.execute<{ blocked: boolean }[]>(`select
      exists(select 1 from tenant_licence_periods where tenant_id=?) or
      exists(select 1 from tenant_terminations where tenant_id=?) as blocked`, [tenantId, tenantId]);
    if (blocked?.blocked) return null;

    const [application] = await tx.execute<FirstPurchaseSource[]>(`select id, m2m_plan_code as plan_code, applicant_type as customer_type, billing_cycle
      from onboarding_applications where tenant_id=? and status='approved' and stage='fleet_ready'
        and m2m_plan_code is not null order by created_at desc, id desc limit 1`, [tenantId]);
    if (application) return application;

    const [legacy] = await tx.execute<FirstPurchaseSource[]>(`select id, m2m_plan_code as plan_code,
      organization_type as customer_type, 'annual' as billing_cycle from system_tenant_onboardings
      where tenant_id=? and status='managed' and organization_type in ('enterprise','owner_operator')
      order by created_at desc, id desc limit 1`, [tenantId]);
    if (!legacy || legacy.plan_code) return legacy ?? null;
    if (!confirmedPlanCode) throw new DeviceSetupRequestUnpricedError('confirm the tenant’s first M2M plan before approval', FIRST_M2M_PLAN_REQUIRED);
    const plan = await this.plans.findByCode(confirmedPlanCode);
    if (!plan?.isActive) throw new DeviceSetupRequestUnpricedError('select an available M2M licence plan');
    await tx.execute('update system_tenant_onboardings set m2m_plan_code=?, updated_at=now() where id=? and m2m_plan_code is null',
      [plan.code, legacy.id]);
    return { ...legacy, plan_code: plan.code };
  }

  /**
   * Paid invoice and payment row for a tenant stock purchase, so it shows under
   * Invoices and Payments. Same transaction as the offer payment, before activation.
   */
  async recordStockPurchase(tx: EntityManager, p: StockPurchasePayment) {
    const [seen] = await tx.execute<{ id: string }[]>('select id from onboarding_payments where reference=?', [p.reference]);
    if (seen) return;
    const today = lagosDate(p.paidAt);
    const period = await this.periods.findActiveByTenant(p.tenantId, today);
    const first = period ? null : await this.firstPurchaseSource(tx, p.tenantId);
    const applicationId = period?.applicationId ?? first?.id;
    const facts = period ? await this.facts.facts(p.tenantId, period.applicationId) : null;
    const customerType = facts?.customerType ?? first?.customer_type;
    if (!applicationId || !customerType) return;
    const charges = await this.chargesFor(p.tenantId, p.quantity, tx);
    const plan = await this.plans.findByCode(charges.planCode);
    const validityDays = plan ? standingTerms(plan, storedBillingCycle(facts?.billingCycle ?? first?.billing_cycle)).validityDays : null;
    const unit = (kind: string) => charges.lines.find((l) => l.kind === kind)?.unitPriceKobo ?? 0;
    // The price can move between approval and payment; the invoice states what was paid.
    const split = charges.totalKobo === p.amountKobo;
    const lines = [
      { kind: 'plan', planCode: charges.planCode, name: charges.planName, unitKobo: split ? unit('licence') : p.amountKobo / p.quantity, validityDays },
      ...(split ? [{ kind: 'installation', planCode: null, name: 'Installation', unitKobo: unit('installation'), validityDays: null }] : []),
    ];
    const number = await this.numbers.next(p.paidAt);
    const invoiceId = randomUUID();
    const email = facts?.billingEmail ?? p.email;
    const customerName = facts?.customerName ?? p.organisation;
    await tx.execute(`insert into billing_invoices (id, number, prefix, year, sequence, application_id, tenant_id,
        customer_name, customer_type, billing_email, status, issue_date, due_date, subtotal_kobo, total_kobo, amount_paid_kobo)
      values (?,?,?,?,?,?,?,?,?,?,'paid',?::date,?::date,?,?,?)`,
    [invoiceId, number.number, number.prefix, number.year, number.sequence, applicationId, p.tenantId,
      customerName, customerType, email, today, today, p.amountKobo, p.amountKobo, p.amountKobo]);
    for (const [position, line] of lines.entries()) {
      await tx.execute(`insert into billing_invoice_lines (id, invoice_id, position, kind, plan_code, name, quantity,
          unit_price_kobo, validity_days) values (?,?,?,?,?,?,?,?,?)`,
      [randomUUID(), invoiceId, position, line.kind, line.planCode, line.name, p.quantity, line.unitKobo, line.validityDays]);
    }
    await tx.execute(`insert into onboarding_payments (id, application_id, tenant_id, reference, provider, amount_kobo,
        billing_email, plan_code, device_count, invoice_id, customer_name, note, status, paid_at)
      values (?,?,?,?,?,?,?,?,?,?,?,'Device request payment','paid',?)`,
    [randomUUID(), applicationId, p.tenantId, p.reference, p.provider, p.amountKobo, email, charges.planCode,
      p.quantity, invoiceId, customerName, p.paidAt]);
  }

  /** Called in the offer payment transaction, never during approval or checkout preview. */
  async activateFirstStockPurchase(tx: EntityManager, tenantId: string, quantity: number, paidAt: Date) {
    const start = lagosDate(paidAt);
    const [active] = await tx.execute<{ id: string }[]>(`select id from tenant_licence_periods
      where tenant_id=? and status='active' and period_end>=?::date for update`, [tenantId, start]);
    if (active) {
      // Stock offer payment is idempotent; each paid batch adds only its purchased units.
      await tx.execute('update tenant_licence_periods set device_count=device_count+?, updated_at=now() where id=?',
        [quantity, active.id]);
      return;
    }
    const source = await this.firstPurchaseSource(tx, tenantId);
    if (!source) return;
    const plan = await this.plans.findByCode(source.plan_code);
    if (!plan || plan.validityDays <= 0) throw new DeviceSetupRequestUnpricedError('the M2M licence validity is unavailable');
    const { validityDays } = standingTerms(plan, storedBillingCycle(source.billing_cycle));
    await tx.execute(`insert into tenant_licence_periods
      (tenant_id, application_id, plan_code, device_count, period_start, period_end)
      values (?,?,?,?,?::date,?::date) on conflict do nothing`,
    [tenantId, source.id, plan.code, quantity, start, addDaysToDate(start, validityDays)]);
  }
}
