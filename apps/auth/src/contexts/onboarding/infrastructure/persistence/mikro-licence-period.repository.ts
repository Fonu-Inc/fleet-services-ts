import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from '@mikro-orm/core';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import {
  DUPLICATE_PAYMENT_NOTE,
  type LicencePeriodOrigin,
  type LicencePeriodRepository,
  type LicencePeriodStatus,
  type NewLicencePeriod,
  type PurchaseSeed,
  type RenewedPeriod,
  type RenewalSettlement,
  type RenewalSettlementInput,
  type StoredLicencePeriod,
} from '@auth/onboarding/domain/licence-period.repository';
import { nextPeriodDates } from '@auth/onboarding/domain/licence-renewal';
import { MONTHLY_VALIDITY_DAYS, storedBillingCycle, type BillingCycle } from '@auth/onboarding/domain/billing-cycle';
import { recomputeInvoicePaid } from './mikro-invoice.repository';

type Row = Record<string, unknown>;

const COLUMNS = `id, tenant_id, application_id, plan_code, device_count,
  to_char(period_start, 'YYYY-MM-DD') as period_start, to_char(period_end, 'YYYY-MM-DD') as period_end,
  status, renewal_invoice_id, origin, paid_at, created_at, updated_at`;

const asDate = (value: unknown) => new Date(value as string | number | Date);

function toPeriod(r: Row): StoredLicencePeriod {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    applicationId: String(r.application_id),
    planCode: String(r.plan_code),
    deviceCount: Number(r.device_count),
    periodStart: String(r.period_start),
    periodEnd: String(r.period_end),
    status: String(r.status) as LicencePeriodStatus,
    renewalInvoiceId: r.renewal_invoice_id == null ? null : String(r.renewal_invoice_id),
    origin: String(r.origin) as LicencePeriodOrigin,
    paidAt: r.paid_at == null ? null : asDate(r.paid_at),
    createdAt: asDate(r.created_at),
    updatedAt: asDate(r.updated_at),
  };
}

@Injectable()
export class MikroLicencePeriodRepository implements LicencePeriodRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async em() {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork();
  }

  private async run(sql: string, params: unknown[] = []): Promise<Row[]> {
    return (await this.em()).getConnection().execute<Row[]>(sql, params);
  }

  async currentPlanCodes(): Promise<Map<string, string>> {
    const rows = await this.run(
      `select distinct on (tenant_id) tenant_id, plan_code from tenant_licence_periods
        order by tenant_id, (status = 'active') desc, period_end desc`,
    );
    return new Map(rows.map((row) => [String(row.tenant_id), String(row.plan_code)]));
  }

  async currentBillingCycles(): Promise<Map<string, BillingCycle>> {
    const rows = await this.run(
      `select distinct on (p.tenant_id) p.tenant_id, a.billing_cycle from tenant_licence_periods p
         join onboarding_applications a on a.id = p.application_id
        order by p.tenant_id, (p.status = 'active') desc, p.period_end desc`,
    );
    return new Map(rows.map((row) => [String(row.tenant_id), storedBillingCycle(row.billing_cycle)]));
  }

  async purchaseSeeds(applicationId?: string): Promise<PurchaseSeed[]> {
    const scope = applicationId ? 'and a.id = ?' : '';
    const rows = await this.run(
      `select distinct on (tenant_id) * from (
         select a.tenant_id, i.application_id, l.plan_code,
                coalesce((select x.quantity from billing_invoice_lines x
                           where x.invoice_id = i.id and x.kind = 'installation' limit 1), l.quantity) as quantity,
                l.validity_days, pay.paid_at
           from billing_invoices i
           join onboarding_applications a on a.id = i.application_id
           join billing_invoice_lines l
             on l.invoice_id = i.id and l.kind = 'plan' and not l.is_renewal
           join lateral (
             select max(p.paid_at) as paid_at from onboarding_payments p
              where p.status = 'paid'
                and (p.invoice_id = i.id
                     or (i.quotation_id is not null and p.quotation_id = i.quotation_id))
           ) pay on pay.paid_at is not null
          where i.status = 'paid' and l.plan_code is not null and l.validity_days is not null ${scope}
         union all
         -- Paid before quotations existed: no invoice, so the application carries the plan.
         select a.tenant_id, a.id, a.m2m_plan_code,
                coalesce((select sum(r.quantity)::int from onboarding_device_requests r where r.application_id = a.id), 1),
                case when a.billing_cycle = 'monthly' then coalesce(pl.monthly_validity_days, ${MONTHLY_VALIDITY_DAYS}) else pl.validity_days end,
                pay.paid_at
           from onboarding_applications a
           join m2m_license_plans pl on pl.code = a.m2m_plan_code
           join lateral (
             select max(p.paid_at) as paid_at from onboarding_payments p
              where p.application_id = a.id and p.status = 'paid' and p.quotation_id is null and p.invoice_id is null
           ) pay on pay.paid_at is not null
          where not exists (select 1 from billing_invoices i where i.application_id = a.id) ${scope}
       ) seed
       where tenant_id is not null and tenant_id <> 'system' and quantity > 0 and validity_days > 0
         and not exists (select 1 from tenant_terminations t where t.tenant_id = seed.tenant_id)
         and not exists (select 1 from tenant_licence_periods t where t.tenant_id = seed.tenant_id)
       order by tenant_id, paid_at desc`,
      applicationId ? [applicationId, applicationId] : [],
    );
    return rows.map((row) => ({
      tenantId: String(row.tenant_id),
      applicationId: String(row.application_id),
      planCode: String(row.plan_code),
      quantity: Number(row.quantity),
      validityDays: Number(row.validity_days),
      paidAt: asDate(row.paid_at),
    }));
  }

  async insertSeeded(period: NewLicencePeriod): Promise<boolean> {
    const rows = await this.run(
      `insert into tenant_licence_periods
         (tenant_id, application_id, plan_code, device_count, period_start, period_end, origin, paid_at)
       values (?, ?, ?, ?, ?::date, ?::date, ?, ?)
       on conflict do nothing returning id`,
      [
        period.tenantId, period.applicationId, period.planCode, period.deviceCount,
        period.periodStart, period.periodEnd, period.origin, period.paidAt,
      ],
    );
    return rows.length === 1;
  }

  async listDue(cutoff: string): Promise<StoredLicencePeriod[]> {
    const rows = await this.run(
      `select ${COLUMNS} from tenant_licence_periods p
        where status in ('active', 'ended') and renewal_invoice_id is null and period_end <= ?::date
          and paid_at is not null
          and not exists (select 1 from tenant_licence_periods newer
            where newer.tenant_id = p.tenant_id and newer.period_end > p.period_end)
          and not exists (select 1 from tenant_terminations t where t.tenant_id = p.tenant_id)
        order by period_end, tenant_id`,
      [cutoff],
    );
    return rows.map(toPeriod);
  }

  async listByTenant(tenantId: string): Promise<StoredLicencePeriod[]> {
    const rows = await this.run(
      `select ${COLUMNS} from tenant_licence_periods
        where tenant_id = ? order by period_start desc, created_at desc`,
      [tenantId],
    );
    return rows.map(toPeriod);
  }

  async findActiveByTenant(tenantId: string, today?: string): Promise<StoredLicencePeriod | null> {
    const rows = await this.run(
      `select ${COLUMNS} from tenant_licence_periods where tenant_id = ? and status = 'active'
        and paid_at is not null ${today ? 'and period_end >= ?::date' : ''} limit 1`,
      today ? [tenantId, today] : [tenantId],
    );
    return rows[0] ? toPeriod(rows[0]) : null;
  }

  async expireBefore(today: string): Promise<void> {
    await this.run(`update tenant_licence_periods set status = 'ended', updated_at = now()
      where status = 'active' and period_end < ?::date`, [today]);
  }

  async findByRenewalInvoiceId(invoiceId: string): Promise<StoredLicencePeriod | null> {
    const rows = await this.run(
      `select ${COLUMNS} from tenant_licence_periods where renewal_invoice_id = ? limit 1`,
      [invoiceId],
    );
    return rows[0] ? toPeriod(rows[0]) : null;
  }

  async periodsForInvoices(invoiceIds: string[]): Promise<Map<string, RenewedPeriod>> {
    if (invoiceIds.length === 0) return new Map();
    const rows = await this.run(
      `select renewal_invoice_id, to_char(period_end, 'YYYY-MM-DD') as period_end, device_count
         from tenant_licence_periods where renewal_invoice_id in (${invoiceIds.map(() => '?').join(', ')})`,
      invoiceIds,
    );
    return new Map(rows.map((row) => [
      String(row.renewal_invoice_id),
      { periodEnd: String(row.period_end), deviceCount: Number(row.device_count) },
    ]));
  }

  async release(periodId: string, planCode: string): Promise<void> {
    await this.run(
      `update tenant_licence_periods set renewal_invoice_id = null, plan_code = ?, updated_at = now()
        where id = ? and status in ('active', 'ended')`,
      [planCode, periodId],
    );
  }

  async end(periodId: string): Promise<void> {
    await this.run(
      `update tenant_licence_periods set status = 'ended', updated_at = now()
        where id = ? and status = 'active'`,
      [periodId],
    );
  }

  async settleRenewalPayment(input: RenewalSettlementInput): Promise<RenewalSettlement> {
    const em = await this.em();
    return em.transactional((tx) => this.settleInTx(tx, input));
  }

  private async settleInTx(tx: EntityManager, input: RenewalSettlementInput): Promise<RenewalSettlement> {
    const connection = tx.getConnection();
    const ctx = tx.getTransactionContext();
    const query = (sql: string, params: unknown[]) => connection.execute<Row[]>(sql, params, 'all', ctx);

    const [invoice] = await query(
      `select status, total_kobo from billing_invoices where id = ? for update`,
      [input.invoiceId],
    );
    const [payment] = await query(`select status, amount_kobo from onboarding_payments where id = ?`, [
      input.paymentId,
    ]);
    if (!invoice || payment?.status !== 'paid') return { outcome: 'not_applicable' };

    const total = Number(invoice.total_kobo);
    const amountKobo = Number(payment.amount_kobo);
    const [others] = await query(
      `select coalesce(sum(amount_kobo), 0) as paid from onboarding_payments
        where invoice_id = ? and status = 'paid' and id <> ?`,
      [input.invoiceId, input.paymentId],
    );
    const closed = invoice.status === 'cancelled' || invoice.status === 'draft';
    // Refused whole when it would take the invoice past its total: the money goes back to the wallet.
    if (closed || Number(others?.paid ?? 0) + amountKobo > total) {
      await query(
        `update onboarding_payments set status = 'refunded', note = ?, updated_at = now()
          where id = ? and status = 'paid' returning id`,
        [DUPLICATE_PAYMENT_NOTE, input.paymentId],
      );
      return { outcome: 'duplicate', amountKobo, reason: closed ? 'invoice_closed' : 'duplicate' };
    }

    await recomputeInvoicePaid(tx, input.invoiceId);
    if (Number(others?.paid ?? 0) + amountKobo < total) return { outcome: 'partial' };
    return this.extendPeriod(query, input);
  }

  private async extendPeriod(
    query: (sql: string, params: unknown[]) => Promise<Row[]>,
    input: RenewalSettlementInput,
  ): Promise<RenewalSettlement> {
    const [period] = await query(
      `select ${COLUMNS} from tenant_licence_periods where renewal_invoice_id = ? for update`,
      [input.invoiceId],
    );
    if (!period) return { outcome: 'no_change', newPeriodEnd: null };
    const current = toPeriod(period);
    const [ineligible] = await query(
      `select 1 where exists (select 1 from tenant_terminations where tenant_id = ?)
        or exists (select 1 from tenant_licence_periods where tenant_id = ? and period_end > ?::date)`,
      [current.tenantId, current.tenantId, current.periodEnd],
    );
    if (current.status === 'renewed' || ineligible) {
      const [active] = await query(
        `select to_char(period_end, 'YYYY-MM-DD') as period_end from tenant_licence_periods
          where tenant_id = ? and status = 'active' limit 1`,
        [current.tenantId],
      );
      return { outcome: 'no_change', newPeriodEnd: active ? String(active.period_end) : null };
    }

    const [line] = await query(
      `select plan_code, validity_days from billing_invoice_lines
        where invoice_id = ? and kind = 'plan' and is_renewal limit 1`,
      [input.invoiceId],
    );
    if (!line || line.validity_days == null) return { outcome: 'no_change', newPeriodEnd: null };

    const next = nextPeriodDates(current.periodEnd, Number(line.validity_days), input.today);
    await query(
      `update tenant_licence_periods set status = 'renewed', updated_at = now()
        where id = ? and status in ('active', 'ended') returning id`,
      [current.id],
    );
    await query(
      `insert into tenant_licence_periods
         (tenant_id, application_id, plan_code, device_count, period_start, period_end, origin, paid_at)
       values (?, ?, ?, ?, ?::date, ?::date, 'renewal',
         (select coalesce(paid_at, now()) from onboarding_payments where id = ?)) returning id`,
      [
        current.tenantId, current.applicationId, String(line.plan_code ?? current.planCode),
        current.deviceCount, next.periodStart, next.periodEnd, input.paymentId,
      ],
    );
    return { outcome: 'renewed', newPeriodEnd: next.periodEnd };
  }
}
