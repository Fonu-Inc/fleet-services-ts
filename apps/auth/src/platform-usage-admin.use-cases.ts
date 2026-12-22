import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { ActivityLogService } from './activity-log.service';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import {
  endOfLagosMonth,
  PLATFORM_USAGE_QUERY,
  type InvoiceFilters,
  type PlatformUsageQuery,
  type ReconciliationTarget,
  type ReconciliationView,
  type UsageEventDetail,
  type UsageEventFilters,
  type UsageEventPage,
  type UsageEventView,
  type UsageTotalsQuery,
  type UsageTotalsRow,
} from './contexts/platform-usage';
import {
  COST_KINDS,
  PLATFORM_USAGE_REPOSITORY,
  type CostKind,
  type PlatformUsageEvent,
  type PlatformUsageRepository,
} from './platform-usage-events';
import { csvDateTime, csvTable } from './readable-csv';
import { ensureSystemActor } from './system-authz';

export class PlatformUsageInputError extends Error {}
export class PlatformUsageNotFoundError extends Error {}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const EXPORT_BATCH = 1000;

export type InvoiceInput = {
  provider: string;
  costKind: CostKind;
  unitName: string;
  month: string;
  invoiceReference: string;
  amountKobo: number;
  billedUnits?: number | null;
  details?: Record<string, unknown>;
};

export type IngestIpInput = {
  provider: string;
  ip: string;
  role: 'enrolment' | 'pool';
  pool?: string | null;
  month: string;
  startDate: string;
  endDate?: string | null;
};

function checkFilters(filters: UsageEventFilters): void {
  for (const key of ['from', 'to'] as const) {
    if (filters[key] && !DAY.test(filters[key]!)) throw new PlatformUsageInputError(`${key} must be YYYY-MM-DD`);
  }
  if (filters.from && filters.to && filters.from > filters.to) throw new PlatformUsageInputError('from is after to');
}

function checkMonth(month: string): void {
  if (!MONTH.test(month)) throw new PlatformUsageInputError('month must be YYYY-MM');
}

function required(value: string | undefined | null, name: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new PlatformUsageInputError(`${name} is required`);
  return trimmed;
}

@Injectable()
export class PlatformUsageAdminUseCases {
  constructor(
    @Inject(PLATFORM_USAGE_QUERY) private readonly query: PlatformUsageQuery,
    @Inject(PLATFORM_USAGE_REPOSITORY) private readonly usage: PlatformUsageRepository,
    @Inject(ActivityLogService) private readonly activityLog: ActivityLogService,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
  ) {}

  private actor(accessToken: string) {
    return ensureSystemActor(accessToken, this.tokenService, this.userRepository);
  }

  async list(accessToken: string, filters: UsageEventFilters, page = 1, limit = 50): Promise<UsageEventPage> {
    await this.actor(accessToken);
    checkFilters(filters);
    return this.query.list(filters, Math.max(1, Math.floor(page)), Math.min(200, Math.max(1, Math.floor(limit))));
  }

  async get(accessToken: string, id: string): Promise<UsageEventDetail> {
    await this.actor(accessToken);
    const detail = await this.query.get(id);
    if (!detail) throw new PlatformUsageNotFoundError('No usage event has that id');
    return detail;
  }

  async totals(accessToken: string, query: UsageTotalsQuery): Promise<UsageTotalsRow[]> {
    await this.actor(accessToken);
    checkFilters(query);
    return this.query.totals(query);
  }

  async exportCsv(accessToken: string, filters: UsageEventFilters, timeZone: string): Promise<string> {
    await this.actor(accessToken);
    checkFilters(filters);
    const rows: Array<Array<string | number | null>> = [];
    for await (const batch of this.query.each(filters, EXPORT_BATCH)) {
      for (const e of batch) {
        rows.push([
          csvDateTime(e.occurredAt, timeZone), e.kind, e.provider, e.tenantName ?? e.tenantId, e.licencePeriodId,
          e.actorType, e.actorName ?? e.actorId, e.reasonCode, e.linkedType, e.linkedId, e.units, e.unitName,
          e.paidFrom, e.walletLedgerEntryId, e.providerReference, e.outcome, e.isRetry ? 'yes' : 'no',
          e.reversesEventId, e.billedAmountKobo === null ? null : e.billedAmountKobo / 100,
          e.costKobo === null ? null : e.costKobo / 100, e.id, e.sourceId,
        ]);
      }
    }
    return csvTable(
      [
        'Occurred', 'Kind', 'Provider', 'Tenant', 'Licence period', 'Actor type', 'Actor', 'Reason',
        'Linked type', 'Linked id', 'Units', 'Unit', 'Paid from', 'Wallet ledger entry', 'Provider reference',
        'Outcome', 'Retry', 'Reverses', 'Billed (NGN)', 'Cost (NGN)', 'Event id', 'Source id',
      ],
      rows,
    );
  }

  async reverse(accessToken: string, id: string, reason: string): Promise<UsageEventView> {
    const actor = await this.actor(accessToken);
    const why = required(reason, 'reason');
    const detail = await this.query.get(id);
    if (!detail) throw new PlatformUsageNotFoundError('No usage event has that id');
    if (detail.event.reversesEventId) throw new PlatformUsageInputError('A correction cannot itself be reversed');
    if (detail.reversals.length > 0) throw new PlatformUsageInputError('This event is already reversed');

    const reversal = await this.writeReversal(detail.event, actor.id, why);
    await this.activityLog.record({
      tenantId: SYSTEM_TENANT_ID,
      actorId: actor.id,
      actorRole: actor.role,
      service: 'auth',
      action: 'platform_usage.reversed',
      entityType: 'platform_usage_event',
      entityId: detail.event.id,
      summary: `Reversed ${detail.event.kind} usage event ${detail.event.id}`,
      metadata: { reason: why, reversalId: reversal.id, units: detail.event.units, tenantId: detail.event.tenantId },
    });
    return this.read(reversal.id);
  }

  private async read(id: string): Promise<UsageEventView> {
    const detail = await this.query.get(id);
    if (!detail) throw new PlatformUsageNotFoundError('The event was written but could not be read back');
    return detail.event;
  }

  /** One reversal per event, however often the request is repeated. */
  private writeReversal(event: UsageEventView, actorId: string, reason: string) {
    return this.usage.append({
      occurredAt: event.occurredAt,
      kind: event.kind,
      purpose: 'reversal',
      tenantId: event.tenantId,
      subjectType: event.linkedType,
      subjectId: event.linkedId,
      provider: event.provider,
      providerReference: null,
      units: -event.units,
      unitName: event.unitName,
      outcome: null,
      isRetry: false,
      sourceId: `reversal:${event.id}`,
      actorType: 'user',
      actorId,
      paidFrom: event.paidFrom,
      reversesEventId: event.id,
      billedAmountKobo: event.billedAmountKobo === null ? null : -event.billedAmountKobo,
      details: { ...event.details, reason, reversedSourceId: event.sourceId },
    });
  }

  /** A row staff enter by hand; dated at the end of its month. */
  private staffEntry(
    actorId: string,
    month: string,
    entry: Pick<PlatformUsageEvent, 'kind' | 'provider' | 'units' | 'unitName' | 'sourceId' | 'paidFrom' | 'details'> & Partial<PlatformUsageEvent>,
  ) {
    return this.usage.append({
      occurredAt: endOfLagosMonth(month),
      purpose: entry.kind,
      tenantId: null,
      subjectType: null,
      subjectId: null,
      providerReference: null,
      outcome: null,
      isRetry: false,
      actorType: 'user',
      actorId,
      ...entry,
    });
  }

  async invoices(accessToken: string, filters: InvoiceFilters) {
    await this.actor(accessToken);
    if (filters.month) checkMonth(filters.month);
    return this.query.invoices(filters);
  }

  async addInvoice(accessToken: string, input: InvoiceInput) {
    const actor = await this.actor(accessToken);
    const provider = required(input.provider, 'provider');
    const unitName = required(input.unitName, 'unitName');
    const reference = required(input.invoiceReference, 'invoiceReference');
    if (!COST_KINDS.includes(input.costKind)) throw new PlatformUsageInputError(`costKind must be one of: ${COST_KINDS.join(', ')}`);
    checkMonth(input.month);
    if (!Number.isInteger(input.amountKobo)) throw new PlatformUsageInputError('amount must be in whole kobo');
    if (input.billedUnits !== undefined && input.billedUnits !== null && !(input.billedUnits >= 0)) {
      throw new PlatformUsageInputError('billedUnits cannot be negative');
    }

    // A reversed invoice keeps its source id, so entering the same reference again needs a new one.
    const earlier = (await this.query.invoices({ provider, costKind: input.costKind, month: input.month })).filter(
      (invoice) => invoice.invoiceReference === reference,
    );
    const live = earlier.find((invoice) => !invoice.reversed);
    if (live) return live;

    const { id } = await this.staffEntry(actor.id, input.month, {
      kind: 'invoice',
      provider,
      providerReference: reference,
      units: input.billedUnits ?? 0,
      unitName,
      paidFrom: 'fonu',
      sourceId: `invoice:${provider}:${input.costKind}:${input.month}:${reference}:${earlier.length}`,
      billedAmountKobo: input.amountKobo,
      details: {
        ...input.details,
        costKind: input.costKind,
        month: input.month,
        ...(input.billedUnits != null && { billedUnits: input.billedUnits }),
      },
    });
    await this.activityLog.record({
      tenantId: SYSTEM_TENANT_ID,
      actorId: actor.id,
      actorRole: actor.role,
      service: 'auth',
      action: 'platform_usage.invoice_entered',
      entityType: 'platform_usage_event',
      entityId: id,
      summary: `Entered ${provider} ${input.costKind} invoice ${reference} for ${input.month}`,
      metadata: { amountKobo: input.amountKobo, billedUnits: input.billedUnits ?? null },
    });
    return (await this.query.invoices({ provider, costKind: input.costKind, month: input.month })).find(
      (invoice) => invoice.id === id,
    );
  }

  async addIngestIp(accessToken: string, input: IngestIpInput): Promise<UsageEventView> {
    const actor = await this.actor(accessToken);
    const provider = required(input.provider, 'provider');
    const ip = required(input.ip, 'ip');
    if (input.role !== 'enrolment' && input.role !== 'pool') throw new PlatformUsageInputError('role must be enrolment or pool');
    checkMonth(input.month);
    if (!DAY.test(input.startDate)) throw new PlatformUsageInputError('startDate must be YYYY-MM-DD');
    if (input.endDate && !DAY.test(input.endDate)) throw new PlatformUsageInputError('endDate must be YYYY-MM-DD');

    // Reversed entries keep their source id, so entering the same IP again needs a new one.
    const logged = await this.query.list(
      { kind: 'ingest_ip', provider, linkedId: ip, from: `${input.month}-01`, to: endOfLagosMonth(input.month).toISOString().slice(0, 10) }, 1, 200,
    );
    const reversed = logged.items.filter((item) => item.reversesEventId).length;

    const { id, created } = await this.staffEntry(actor.id, input.month, {
      kind: 'ingest_ip',
      provider,
      subjectType: 'ip',
      subjectId: ip,
      units: 1,
      unitName: 'ip_month',
      paidFrom: 'm2m_licence',
      sourceId: `ingest-ip:${provider}:${ip}:${input.month}:${reversed}`,
      details: {
        ip,
        role: input.role,
        pool: input.pool?.trim() || null,
        month: input.month,
        startDate: input.startDate,
        endDate: input.endDate || null,
      },
    });
    if (created) {
      await this.activityLog.record({
        tenantId: SYSTEM_TENANT_ID,
        actorId: actor.id,
        actorRole: actor.role,
        service: 'auth',
        action: 'platform_usage.ingest_ip_entered',
        entityType: 'platform_usage_event',
        entityId: id,
        summary: `Entered ingest IP ${ip} (${input.role}) for ${input.month}`,
        metadata: { provider },
      });
    }
    return this.read(id);
  }

  async reconciliations(accessToken: string, filters: InvoiceFilters) {
    await this.actor(accessToken);
    if (filters.month) checkMonth(filters.month);
    return this.query.reconciliations(filters);
  }

  /**
   * Effective unit cost = the month's invoices / units logged. A re-run reverses the current
   * reconciliation first, so exactly one stands for a provider, cost kind, unit and month.
   */
  async reconcile(
    accessToken: string,
    input: ReconciliationTarget,
  ): Promise<ReconciliationView> {
    const actor = await this.actor(accessToken);
    const provider = required(input.provider, 'provider');
    const unitName = required(input.unitName, 'unitName');
    if (!COST_KINDS.includes(input.costKind)) throw new PlatformUsageInputError(`costKind must be one of: ${COST_KINDS.join(', ')}`);
    checkMonth(input.month);
    const target = { provider, costKind: input.costKind, unitName, month: input.month };

    const written = await this.query.withReconciliationLock(target, async (figures) => {
      if (figures.invoiceTotalKobo === 0) throw new PlatformUsageInputError('Enter the invoice for this month first');
      if (figures.currentReconciliationId) {
        const current = await this.query.get(figures.currentReconciliationId);
        if (current) await this.writeReversal(current.event, actor.id, 'Superseded by a new reconciliation');
      }
      // Twelve digits, because a byte costs a tiny fraction of a kobo.
      const effective = figures.unitsLogged > 0 ? Number((figures.invoiceTotalKobo / figures.unitsLogged).toPrecision(12)) : null;
      const details = {
        costKind: input.costKind,
        month: input.month,
        invoiceTotalKobo: figures.invoiceTotalKobo,
        billedUnits: figures.billedUnits,
        gapUnits: figures.billedUnits === null ? null : figures.billedUnits - figures.unitsLogged,
        ...(effective !== null && { effectiveUnitCostKobo: effective }),
      };
      const { id } = await this.staffEntry(actor.id, input.month, {
        kind: 'reconciliation',
        provider,
        units: figures.unitsLogged,
        unitName,
        paidFrom: 'fonu',
        sourceId: `reconciliation:${provider}:${input.costKind}:${unitName}:${input.month}:${randomUUID()}`,
        details,
      });
      return { id, details };
    });

    await this.activityLog.record({
      tenantId: SYSTEM_TENANT_ID,
      actorId: actor.id,
      actorRole: actor.role,
      service: 'auth',
      action: 'platform_usage.reconciled',
      entityType: 'platform_usage_event',
      entityId: written.id,
      summary: `Reconciled ${provider} ${input.costKind} for ${input.month}`,
      metadata: written.details,
    });
    const views = await this.query.reconciliations({ provider, costKind: input.costKind, month: input.month });
    const view = views.find((candidate) => candidate.id === written.id);
    if (!view) throw new PlatformUsageNotFoundError('The reconciliation was written but could not be read back');
    return view;
  }
}
