import type { CostKind, PlatformUsageKind, UsageActorType, UsagePaidFrom } from '../../../platform-usage-events';

export const TOTALS_GROUP_FIELDS = [
  'kind', 'provider', 'tenantId', 'licencePeriodId', 'actorType', 'actorId', 'reasonCode', 'paidFrom', 'outcome', 'unitName',
] as const;
export type TotalsGroupField = (typeof TOTALS_GROUP_FIELDS)[number];

export const TOTALS_INTERVALS = ['day', 'week', 'month', 'none'] as const;
export type TotalsInterval = (typeof TOTALS_INTERVALS)[number];

/** from and to are Lagos calendar days, inclusive. */
export type UsageEventFilters = {
  from?: string;
  to?: string;
  tenantId?: string;
  licencePeriodId?: string;
  kind?: string;
  provider?: string;
  actorId?: string;
  reasonCode?: string;
  linkedType?: string;
  linkedId?: string;
  outcome?: string;
  paidFrom?: string;
};

export type UsageEventView = {
  id: string;
  occurredAt: Date;
  recordedAt: Date;
  kind: PlatformUsageKind;
  provider: string;
  tenantId: string | null;
  tenantName: string | null;
  licencePeriodId: string | null;
  actorType: UsageActorType;
  actorId: string | null;
  actorName: string | null;
  reasonCode: string;
  linkedType: string | null;
  linkedId: string | null;
  units: number;
  unitName: string;
  paidFrom: UsagePaidFrom;
  walletLedgerEntryId: string | null;
  providerReference: string | null;
  outcome: string | null;
  isRetry: boolean;
  sourceId: string;
  reversesEventId: string | null;
  billedAmountKobo: number | null;
  details: Record<string, unknown>;
  /** Null until the month is reconciled, and always on invoice and reconciliation rows. */
  costKobo: number | null;
};

export type UsageEventPage = { items: UsageEventView[]; total: number; page: number; limit: number };

export type WalletEntryView = {
  id: string;
  direction: string;
  category: string;
  amountKobo: number;
  reason: string;
  createdAt: Date;
};

export type UsageEventDetail = {
  event: UsageEventView;
  reversals: UsageEventView[];
  walletLedgerEntry: WalletEntryView | null;
};

export type UsageTotalsQuery = UsageEventFilters & {
  groupBy: TotalsGroupField[];
  interval: TotalsInterval;
  /** Leaves corrections out, showing what was first logged. */
  gross: boolean;
};

export type UsageTotalsRow = {
  period: string | null;
  group: Partial<Record<TotalsGroupField, string | null>>;
  count: number;
  units: number;
  costKobo: number;
  unreconciledUnits: number;
  tenantPaidKobo: number;
};

export type InvoiceFilters = { provider?: string; costKind?: string; month?: string };

export type InvoiceView = {
  id: string;
  provider: string;
  costKind: string;
  unitName: string;
  month: string;
  invoiceReference: string | null;
  amountKobo: number;
  billedUnits: number | null;
  details: Record<string, unknown>;
  recordedAt: Date;
  actorId: string | null;
  reversed: boolean;
};

export type ReconciliationView = {
  id: string;
  provider: string;
  costKind: string;
  unitName: string;
  month: string;
  invoiceTotalKobo: number;
  unitsLogged: number;
  billedUnits: number | null;
  gapUnits: number | null;
  effectiveUnitCostKobo: number | null;
  recordedAt: Date;
  actorId: string | null;
  current: boolean;
};

export type ReconciliationTarget = { provider: string; costKind: CostKind; unitName: string; month: string };

export type ReconciliationFigures = {
  invoiceTotalKobo: number;
  unitsLogged: number;
  billedUnits: number | null;
  currentReconciliationId: string | null;
};

export interface PlatformUsageQuery {
  list(filters: UsageEventFilters, page: number, limit: number): Promise<UsageEventPage>;
  get(id: string): Promise<UsageEventDetail | null>;
  /** Every match, oldest first, for export. */
  each(filters: UsageEventFilters, batch: number): AsyncGenerator<UsageEventView[]>;
  totals(query: UsageTotalsQuery): Promise<UsageTotalsRow[]>;
  invoices(filters: InvoiceFilters): Promise<InvoiceView[]>;
  reconciliations(filters: InvoiceFilters): Promise<ReconciliationView[]>;
  /** Runs `write` under a per-month lock so two reconciliations of one month cannot interleave. */
  withReconciliationLock<T>(target: ReconciliationTarget, write: (figures: ReconciliationFigures) => Promise<T>): Promise<T>;
  /** Bytes each tenant holds now, every storage source added together. */
  storedBytesByTenant(): Promise<Array<{ tenantId: string; bytes: number }>>;
}

export const PLATFORM_USAGE_QUERY = Symbol('PLATFORM_USAGE_QUERY');
