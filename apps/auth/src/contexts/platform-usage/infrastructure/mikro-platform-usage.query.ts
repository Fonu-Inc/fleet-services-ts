import { isUUID } from 'class-validator';
import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from '@mikro-orm/postgresql';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { PlatformUsageKind, UsageActorType, UsagePaidFrom } from '../../../platform-usage-events';
import type {
  InvoiceFilters,
  InvoiceView,
  PlatformUsageQuery,
  ReconciliationFigures,
  ReconciliationTarget,
  ReconciliationView,
  TotalsGroupField,
  UsageEventDetail,
  UsageEventFilters,
  UsageEventPage,
  UsageEventView,
  UsageTotalsQuery,
  UsageTotalsRow,
} from '../domain/platform-usage-query';

type Row = Record<string, unknown>;
type Where = { sql: string; params: unknown[] };

const LAGOS = `'Africa/Lagos'`;
const lagosDay = (column: string) => `(${column} at time zone ${LAGOS})::date`;
const lagosMonth = (column: string) => `to_char(${column} at time zone ${LAGOS}, 'YYYY-MM')`;
const NOT_REVERSED = (alias: string) =>
  `not exists (select 1 from platform_usage_events x where x.reverses_event_id = ${alias}.id)`;
const USAGE_ONLY = (alias: string) => `${alias}.kind not in ('invoice', 'reconciliation')`;

/** The effective unit cost of every reconciled month that has not been superseded. */
const RATES_CTE = `rates as (
  select r.provider, r.details->>'costKind' as cost_kind, r.unit_name, r.details->>'month' as month,
         (r.details->>'effectiveUnitCostKobo')::numeric as rate
    from platform_usage_events r
   where r.kind = 'reconciliation' and r.reverses_event_id is null
     and r.details->>'effectiveUnitCostKobo' is not null and ${NOT_REVERSED('r')}
)`;

const TENANT_NAME = (column: string) => `coalesce(
  (select nullif(branding->>'organizationName', '') from auth_organization_settings where tenant_id = ${column}),
  (select nullif(company->>'companyName', '') from system_tenant_onboardings where tenant_id = ${column}))`;

const ACTOR_NAME = `(select coalesce(nullif(btrim(u.profile->>'fullName'), ''), u.email) from auth_users u where u.id = e.actor_id)`;

const VIEW_SELECT = `e.*, ${TENANT_NAME('e.tenant_id')} as tenant_name, ${ACTOR_NAME} as actor_name,
  case when e.kind in ('invoice', 'reconciliation') or r.rate is null then null
       else round(e.units * r.rate) end as cost_kobo`;

const VIEW_FROM = `platform_usage_events e
  left join rates r on r.cost_kind = e.kind and r.provider = e.provider and r.unit_name = e.unit_name
                   and r.month = ${lagosMonth('e.occurred_at')}`;

const GROUP_COLUMNS: Record<TotalsGroupField, string> = {
  kind: 'e.kind',
  provider: 'e.provider',
  tenantId: 'e.tenant_id',
  licencePeriodId: 'e.licence_period_id::text',
  actorType: 'e.actor_type',
  actorId: 'e.actor_id',
  reasonCode: 'e.purpose',
  paidFrom: 'e.paid_from',
  outcome: 'e.outcome',
  unitName: 'e.unit_name',
};

/** Exact-match filters and the column each reads. */
const FILTER_COLUMNS: Record<Exclude<keyof UsageEventFilters, 'from' | 'to'>, string> = {
  tenantId: 'e.tenant_id',
  licencePeriodId: 'e.licence_period_id::text',
  kind: 'e.kind',
  provider: 'e.provider',
  actorId: 'e.actor_id',
  reasonCode: 'e.purpose',
  linkedType: 'e.subject_type',
  linkedId: 'e.subject_id',
  outcome: 'e.outcome',
  paidFrom: 'e.paid_from',
};

const str = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const num = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));

function eventFilters(f: UsageEventFilters): Where {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    clauses.push(sql);
    params.push(value);
  };
  if (f.from) add(`e.occurred_at >= (?::date)::timestamp at time zone ${LAGOS}`, f.from);
  if (f.to) add(`e.occurred_at < (?::date + 1)::timestamp at time zone ${LAGOS}`, f.to);
  for (const [field, column] of Object.entries(FILTER_COLUMNS)) {
    const value = f[field as keyof typeof FILTER_COLUMNS];
    if (value) add(`${column} = ?`, value);
  }
  return { sql: clauses.length ? clauses.join(' and ') : 'true', params };
}

function toView(row: Row): UsageEventView {
  return {
    id: String(row.id),
    occurredAt: new Date(row.occurred_at as string),
    recordedAt: new Date(row.created_at as string),
    kind: row.kind as PlatformUsageKind,
    provider: String(row.provider),
    tenantId: str(row.tenant_id),
    tenantName: str(row.tenant_name),
    licencePeriodId: str(row.licence_period_id),
    actorType: row.actor_type as UsageActorType,
    actorId: str(row.actor_id),
    actorName: str(row.actor_name),
    reasonCode: String(row.purpose),
    linkedType: str(row.subject_type),
    linkedId: str(row.subject_id),
    units: Number(row.units),
    unitName: String(row.unit_name),
    paidFrom: row.paid_from as UsagePaidFrom,
    walletLedgerEntryId: str(row.wallet_ledger_entry_id),
    providerReference: str(row.provider_reference),
    outcome: str(row.outcome),
    isRetry: Boolean(row.is_retry),
    sourceId: String(row.source_id),
    reversesEventId: str(row.reverses_event_id),
    billedAmountKobo: row.billed_amount_kobo === null || row.billed_amount_kobo === undefined ? null : Number(row.billed_amount_kobo),
    details: (row.details as Record<string, unknown>) ?? {},
    costKobo: row.cost_kobo === null || row.cost_kobo === undefined ? null : Number(row.cost_kobo),
  };
}

function periodExpr(interval: UsageTotalsQuery['interval'], day: string): string | null {
  switch (interval) {
    case 'day':
      return `to_char(${day}, 'YYYY-MM-DD')`;
    case 'week':
      return `to_char(date_trunc('week', ${day})::date, 'YYYY-MM-DD')`;
    case 'month':
      return `to_char(${day}, 'YYYY-MM')`;
    case 'none':
      return null;
  }
}

@Injectable()
export class MikroPlatformUsageQuery implements PlatformUsageQuery {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async em(): Promise<EntityManager> {
    return (await getAuthOrm(this.config.db)).em.fork() as unknown as EntityManager;
  }

  private async run(sql: string, params: unknown[] = []): Promise<Row[]> {
    return (await (await this.em()).getConnection().execute(sql, params)) as Row[];
  }

  async list(filters: UsageEventFilters, page: number, limit: number): Promise<UsageEventPage> {
    const where = eventFilters(filters);
    const [[count], rows] = await Promise.all([
      this.run(`select count(*)::bigint as total from platform_usage_events e where ${where.sql}`, where.params),
      this.run(
        `with ${RATES_CTE}
         select ${VIEW_SELECT} from ${VIEW_FROM}
          where ${where.sql}
          order by e.occurred_at desc, e.id
          limit ? offset ?`,
        [...where.params, limit, (page - 1) * limit],
      ),
    ]);
    return { items: rows.map(toView), total: num(count?.total), page, limit };
  }

  async get(id: string): Promise<UsageEventDetail | null> {
    if (!isUUID(id)) return null;
    const [row] = await this.run(`with ${RATES_CTE} select ${VIEW_SELECT} from ${VIEW_FROM} where e.id = ?`, [id]);
    if (!row) return null;
    const event = toView(row);
    const [reversals, ledger] = await Promise.all([
      this.run(
        `with ${RATES_CTE} select ${VIEW_SELECT} from ${VIEW_FROM} where e.reverses_event_id = ? order by e.created_at`,
        [event.id],
      ),
      event.walletLedgerEntryId
        ? this.run(
            'select id, direction, category, amount_kobo, reason, created_at from wallet_ledger_entries where id = ?',
            [event.walletLedgerEntryId],
          )
        : Promise.resolve([] as Row[]),
    ]);
    const entry = ledger[0];
    return {
      event,
      reversals: reversals.map(toView),
      walletLedgerEntry: entry
        ? {
            id: String(entry.id),
            direction: String(entry.direction),
            category: String(entry.category),
            amountKobo: num(entry.amount_kobo),
            reason: String(entry.reason),
            createdAt: new Date(entry.created_at as string),
          }
        : null,
    };
  }

  async *each(filters: UsageEventFilters, batch: number): AsyncGenerator<UsageEventView[]> {
    const where = eventFilters(filters);
    let after: { at: string; id: string } | null = null;
    for (;;) {
      const cursor: string = after ? 'and (e.occurred_at, e.id::text) > (?::timestamptz, ?)' : '';
      const rows = await this.run(
        `with ${RATES_CTE}
         select ${VIEW_SELECT}, e.occurred_at::text as cursor_at from ${VIEW_FROM}
          where ${where.sql} ${cursor}
          order by e.occurred_at, e.id::text
          limit ?`,
        [...where.params, ...(after ? [after.at, after.id] : []), batch],
      );
      if (rows.length === 0) return;
      yield rows.map(toView);
      const last = rows[rows.length - 1];
      after = { at: String(last.cursor_at), id: String(last.id) };
      if (rows.length < batch) return;
    }
  }

  // shortcut: reads the log directly, add a daily roll-up once a month holds millions of rows.
  async totals(query: UsageTotalsQuery): Promise<UsageTotalsRow[]> {
    const where = eventFilters(query);
    const period = periodExpr(query.interval, lagosDay('e.occurred_at'));
    const groups = query.groupBy.map((field) => GROUP_COLUMNS[field]);
    const columns = [period ?? 'null::text', ...groups];
    const rows = await this.run(
      `with ${RATES_CTE}
       select ${columns.map((column, i) => `${column} as ${i === 0 ? 'period' : `g${i - 1}`}`).join(', ')},
              count(*) as event_count,
              coalesce(sum(e.units), 0) as units,
              round(coalesce(sum(e.units * r.rate), 0)) as cost_kobo,
              coalesce(sum(case when r.rate is null then e.units else 0 end), 0) as unreconciled_units,
              coalesce(sum(w.amount_kobo), 0) as tenant_paid_kobo
         from ${VIEW_FROM}
         left join wallet_ledger_entries w on w.id = e.wallet_ledger_entry_id
        where ${USAGE_ONLY('e')} and ${where.sql}
          ${query.gross ? 'and e.reverses_event_id is null' : ''}
        group by ${columns.map((_, i) => i + 1).join(', ')}
        order by 1 nulls first, event_count desc${groups.map((_, i) => `, ${i + 2}`).join('')}`,
      where.params,
    );
    return rows.map((row) => this.toTotals(row, query.groupBy));
  }

  private toTotals(row: Row, groupBy: TotalsGroupField[]): UsageTotalsRow {
    return {
      period: str(row.period),
      group: Object.fromEntries(groupBy.map((field, i) => [field, str(row[`g${i}`])])),
      count: num(row.event_count),
      units: num(row.units),
      costKobo: num(row.cost_kobo),
      unreconciledUnits: num(row.unreconciled_units),
      tenantPaidKobo: num(row.tenant_paid_kobo),
    };
  }

  async invoices(filters: InvoiceFilters): Promise<InvoiceView[]> {
    const { sql, params } = this.invoiceWhere(filters);
    const rows = await this.run(
      `select e.*, ${NOT_REVERSED('e')} as live from platform_usage_events e
        where e.kind = 'invoice' and e.reverses_event_id is null and ${sql}
        order by e.details->>'month' desc, e.provider, e.created_at desc`,
      params,
    );
    return rows.map((row) => {
      const details = (row.details as Record<string, unknown>) ?? {};
      return {
        id: String(row.id),
        provider: String(row.provider),
        costKind: String(details.costKind ?? ''),
        unitName: String(row.unit_name),
        month: String(details.month ?? ''),
        invoiceReference: str(row.provider_reference),
        amountKobo: num(row.billed_amount_kobo),
        billedUnits: details.billedUnits === undefined || details.billedUnits === null ? null : Number(details.billedUnits),
        details,
        recordedAt: new Date(row.created_at as string),
        actorId: str(row.actor_id),
        reversed: !row.live,
      };
    });
  }

  async reconciliations(filters: InvoiceFilters): Promise<ReconciliationView[]> {
    const { sql, params } = this.invoiceWhere(filters);
    const rows = await this.run(
      `select e.*, ${NOT_REVERSED('e')} as live from platform_usage_events e
        where e.kind = 'reconciliation' and e.reverses_event_id is null and ${sql}
        order by e.details->>'month' desc, e.provider, e.created_at desc`,
      params,
    );
    return rows.map((row) => {
      const d = (row.details as Record<string, unknown>) ?? {};
      const optional = (value: unknown) => (value === undefined || value === null ? null : Number(value));
      return {
        id: String(row.id),
        provider: String(row.provider),
        costKind: String(d.costKind ?? ''),
        unitName: String(row.unit_name),
        month: String(d.month ?? ''),
        invoiceTotalKobo: num(d.invoiceTotalKobo),
        unitsLogged: Number(row.units),
        billedUnits: optional(d.billedUnits),
        gapUnits: optional(d.gapUnits),
        effectiveUnitCostKobo: optional(d.effectiveUnitCostKobo),
        recordedAt: new Date(row.created_at as string),
        actorId: str(row.actor_id),
        current: Boolean(row.live),
      };
    });
  }

  private invoiceWhere(filters: InvoiceFilters): Where {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filters.provider) {
      clauses.push('e.provider = ?');
      params.push(filters.provider);
    }
    if (filters.costKind) {
      clauses.push(`e.details->>'costKind' = ?`);
      params.push(filters.costKind);
    }
    if (filters.month) {
      clauses.push(`e.details->>'month' = ?`);
      params.push(filters.month);
    }
    return { sql: clauses.length ? clauses.join(' and ') : 'true', params };
  }

  async withReconciliationLock<T>(
    target: ReconciliationTarget,
    write: (figures: ReconciliationFigures) => Promise<T>,
  ): Promise<T> {
    return (await this.em()).transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [
        `platform-usage-reconcile:${target.provider}:${target.costKind}:${target.unitName}:${target.month}`,
      ]);
      const liveInvoices = `from platform_usage_events i
             where i.kind = 'invoice' and i.reverses_event_id is null and ${NOT_REVERSED('i')}
               and i.provider = ? and i.details->>'costKind' = ? and i.details->>'month' = ?`;
      // Usage units net out because a reversal carries the negated units.
      const [figures] = (await tx.execute(
        `select
           (select coalesce(sum(i.billed_amount_kobo), 0) ${liveInvoices}) as invoice_total,
           (select sum((i.details->>'billedUnits')::numeric) ${liveInvoices}
               and i.details->>'billedUnits' is not null) as billed_units,
           (select coalesce(sum(units), 0) from platform_usage_events
             where kind = ? and provider = ? and unit_name = ? and ${lagosMonth('occurred_at')} = ?) as units_logged,
           (select r.id from platform_usage_events r
             where r.kind = 'reconciliation' and r.reverses_event_id is null and r.provider = ?
               and r.details->>'costKind' = ? and r.unit_name = ? and r.details->>'month' = ? and ${NOT_REVERSED('r')}
             order by r.created_at desc limit 1) as current_id`,
        [
          target.provider, target.costKind, target.month,
          target.provider, target.costKind, target.month,
          target.costKind, target.provider, target.unitName, target.month,
          target.provider, target.costKind, target.unitName, target.month,
        ],
      )) as Row[];
      return write({
        invoiceTotalKobo: num(figures?.invoice_total),
        unitsLogged: num(figures?.units_logged),
        billedUnits: figures?.billed_units === null || figures?.billed_units === undefined ? null : Number(figures.billed_units),
        currentReconciliationId: str(figures?.current_id),
      });
    });
  }

  async storedBytesByTenant(): Promise<Array<{ tenantId: string; bytes: number }>> {
    const rows = await this.run(
      'select tenant_id, sum(bytes_used)::bigint as bytes from tenant_storage_usage group by tenant_id having sum(bytes_used) > 0',
    );
    return rows.map((row) => ({ tenantId: String(row.tenant_id), bytes: num(row.bytes) }));
  }
}
