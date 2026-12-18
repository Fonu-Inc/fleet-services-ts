import { Injectable } from '@nestjs/common';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OnboardingApplicantType } from '@auth/onboarding/domain/onboarding-application.repository';

export type FirstPurchaseSource = {
  id: string;
  plan_code: string;
  customer_type: OnboardingApplicantType;
  billing_cycle: string;
};
export type StockPurchaseInvoice = {
  id: string; number: string; prefix: string; year: number; sequence: number; applicationId: string; tenantId: string;
  customerName: string; customerType: string; email: string; issueDate: string; amountKobo: number;
};
export type StockPurchaseInvoiceLine = { kind: string; planCode: string | null; name: string; quantity: number; unitKobo: number; validityDays: number | null };
export type StockPurchasePaymentRow = {
  applicationId: string; tenantId: string; reference: string; provider: string; amountKobo: number; email: string;
  planCode: string; quantity: number; invoiceId: string; customerName: string; paidAt: Date; method: string; note?: string;
};

/** Licence period, invoice and payment rows behind tenant stock purchases; every method runs in the caller's transaction. */
@Injectable()
export class DeviceSetupPricingRepository {
  /** True once the tenant has had a paid licence period or was terminated. */
  async firstPurchaseBlocked(tx: EntityManager, tenantId: string) {
    const [blocked] = await tx.execute<{ blocked: boolean }[]>(`select
      exists(select 1 from tenant_licence_periods where tenant_id=? and paid_at is not null) or
      exists(select 1 from tenant_terminations where tenant_id=?) as blocked`, [tenantId, tenantId]);
    return !!blocked?.blocked;
  }

  async fleetReadyApplication(tx: EntityManager, tenantId: string): Promise<FirstPurchaseSource | undefined> {
    const [application] = await tx.execute<FirstPurchaseSource[]>(`select id, m2m_plan_code as plan_code, applicant_type as customer_type, billing_cycle
      from onboarding_applications where tenant_id=? and status='approved' and stage='fleet_ready'
        and m2m_plan_code is not null order by created_at desc, id desc limit 1`, [tenantId]);
    return application;
  }

  async legacyOnboarding(tx: EntityManager, tenantId: string): Promise<FirstPurchaseSource | undefined> {
    const [legacy] = await tx.execute<FirstPurchaseSource[]>(`select id, m2m_plan_code as plan_code,
      organization_type as customer_type, 'annual' as billing_cycle from system_tenant_onboardings
      where tenant_id=? and status in ('managed','pending_activation') and organization_type in ('enterprise','owner_operator')
        and not exists (select 1 from onboarding_applications a where a.tenant_id = system_tenant_onboardings.tenant_id)
      order by created_at desc, id desc limit 1`, [tenantId]);
    return legacy;
  }

  async setLegacyPlan(tx: EntityManager, onboardingId: string, planCode: string) {
    await tx.execute('update system_tenant_onboardings set m2m_plan_code=?, updated_at=now() where id=? and m2m_plan_code is null',
      [planCode, onboardingId]);
  }

  async paymentRecorded(tx: EntityManager, reference: string) {
    const [seen] = await tx.execute<{ id: string }[]>('select id from onboarding_payments where reference=?', [reference]);
    return !!seen;
  }

  async insertPaidInvoice(tx: EntityManager, i: StockPurchaseInvoice) {
    await tx.execute(`insert into billing_invoices (id, number, prefix, year, sequence, application_id, tenant_id,
        customer_name, customer_type, billing_email, status, issue_date, due_date, subtotal_kobo, total_kobo, amount_paid_kobo)
      values (?,?,?,?,?,?,?,?,?,?,'paid',?::date,?::date,?,?,?)`,
    [i.id, i.number, i.prefix, i.year, i.sequence, i.applicationId, i.tenantId,
      i.customerName, i.customerType, i.email, i.issueDate, i.issueDate, i.amountKobo, i.amountKobo, i.amountKobo]);
  }

  async insertInvoiceLine(tx: EntityManager, id: string, invoiceId: string, position: number, line: StockPurchaseInvoiceLine) {
    await tx.execute(`insert into billing_invoice_lines (id, invoice_id, position, kind, plan_code, name, quantity,
          unit_price_kobo, validity_days) values (?,?,?,?,?,?,?,?,?)`,
    [id, invoiceId, position, line.kind, line.planCode, line.name, line.quantity, line.unitKobo, line.validityDays]);
  }

  async insertPaidPayment(tx: EntityManager, id: string, p: StockPurchasePaymentRow) {
    await tx.execute(`insert into onboarding_payments (id, application_id, tenant_id, reference, provider, amount_kobo,
        billing_email, plan_code, device_count, invoice_id, customer_name, note, status, paid_at, method)
      values (?,?,?,?,?,?,?,?,?,?,?,?,'paid',?,?)`,
    [id, p.applicationId, p.tenantId, p.reference, p.provider, p.amountKobo, p.email, p.planCode,
      p.quantity, p.invoiceId, p.customerName, p.note ?? 'Device request payment', p.paidAt, p.method]);
  }

  /** Serialises licence purchases per tenant for the rest of the transaction. */
  async lockLicencePurchase(tx: EntityManager, tenantId: string) {
    await tx.execute(`select pg_advisory_xact_lock(hashtext('licence_purchase:' || ?))`, [tenantId]);
  }

  async customerContact(tx: EntityManager, tenantId: string) {
    const [row] = await tx.execute<{ name: string | null; email: string | null }[]>(`select
      coalesce((select nullif(case when applicant_type = 'owner_operator' then contact_full_name else organization_name end, '')
                  from onboarding_applications where tenant_id=? order by created_at desc limit 1),
               (select nullif(company->>'companyName', '') from system_tenant_onboardings where tenant_id=? order by created_at desc limit 1)) as name,
      coalesce((select coalesce(billing_email, business_email) from onboarding_applications where tenant_id=? order by created_at desc limit 1),
               (select invited_email from system_tenant_onboardings where tenant_id=? order by created_at desc limit 1)) as email`,
    [tenantId, tenantId, tenantId, tenantId]);
    return { name: row?.name ?? null, email: row?.email ?? null };
  }

  async fleetDeviceCount(tx: EntityManager, tenantId: string) {
    const [fleet] = await tx.execute<{ present: boolean }[]>("select to_regclass('fleet_devices') is not null as present");
    if (!fleet?.present) return 0;
    const [row] = await tx.execute<{ n: number }[]>('select count(*)::int as n from fleet_devices where tenant_id=?', [tenantId]);
    return Number(row?.n ?? 0);
  }

  /** Row-locked so concurrent paid batches add their units one at a time. */
  async lockActivePeriod(tx: EntityManager, tenantId: string, start: string) {
    const [active] = await tx.execute<{ id: string }[]>(`select id from tenant_licence_periods
      where tenant_id=? and status='active' and paid_at is not null and period_end>=?::date for update`, [tenantId, start]);
    return active;
  }

  async addPeriodDevices(tx: EntityManager, periodId: string, quantity: number) {
    await tx.execute('update tenant_licence_periods set device_count=device_count+?, updated_at=now() where id=?',
      [quantity, periodId]);
  }

  async insertPeriod(tx: EntityManager, p: { tenantId: string; applicationId: string; planCode: string; quantity: number; start: string; end: string; paidAt: Date }) {
    await tx.execute(`update tenant_licence_periods set status='ended', updated_at=now()
      where tenant_id=? and status='active' and paid_at is null`, [p.tenantId]);
    await tx.execute(`insert into tenant_licence_periods
      (tenant_id, application_id, plan_code, device_count, period_start, period_end, paid_at)
      values (?,?,?,?,?::date,?::date,?)
      on conflict (tenant_id, period_end) do update set status='active', application_id=excluded.application_id,
        plan_code=excluded.plan_code, device_count=excluded.device_count, period_start=excluded.period_start,
        origin='purchase', paid_at=excluded.paid_at, updated_at=now()
      where tenant_licence_periods.paid_at is null`,
    [p.tenantId, p.applicationId, p.planCode, p.quantity, p.start, p.end, p.paidAt]);
  }
}
