import { EntitySchema } from '@mikro-orm/core';

export class BundleCarrierRecord {
  id!: string;
  name!: string;
  displayName!: string;
  active!: boolean;
  createdAt!: Date;
  updatedAt!: Date;
}

export const BundleCarrierRecordSchema = new EntitySchema<BundleCarrierRecord>({
  class: BundleCarrierRecord,
  tableName: 'bundle_carriers',
  properties: {
    id: { type: 'string', length: 64, primary: true },
    name: { type: 'string', length: 128 },
    displayName: { fieldName: 'display_name', type: 'string', length: 128 },
    active: { type: 'boolean', default: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class BundleCatalogRecord {
  id!: string;
  code!: string;
  name!: string;
  carrierId!: string;
  dataAmountGb!: number;
  validityDays!: number;
  billingCycle!: string;
  priceKobo!: number;
  currency!: string;
  active!: boolean;
  createdAt!: Date;
  updatedAt!: Date;
}

export const BundleCatalogRecordSchema = new EntitySchema<BundleCatalogRecord>({
  class: BundleCatalogRecord,
  tableName: 'bundle_catalog',
  properties: {
    id: { type: 'string', length: 255, primary: true },
    code: { type: 'string', length: 128, unique: true },
    name: { type: 'string', length: 255 },
    carrierId: { fieldName: 'carrier_id', type: 'string', length: 64, index: true },
    dataAmountGb: { fieldName: 'data_amount_gb', type: 'number', columnType: 'numeric(8,2)', default: 0 },
    validityDays: { fieldName: 'validity_days', type: 'number', default: 30 },
    billingCycle: { fieldName: 'billing_cycle', type: 'string', length: 16, default: 'monthly' },
    priceKobo: { fieldName: 'price_kobo', type: 'bigint', default: 0 },
    currency: { type: 'string', length: 8, default: 'NGN' },
    active: { type: 'boolean', default: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class TelecomMasterRequestRecord {
  id!: string;
  tenantId!: string | null;
  organizationName!: string;
  contactEmail!: string;
  applicationId!: string | null;
  applicationReference!: string;
  msisdn!: string | null;
  simSerial!: string | null;
  numberType!: string;
  status!: string;
  mtnReference!: string | null;
  failureReason!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const TelecomMasterRequestRecordSchema = new EntitySchema<TelecomMasterRequestRecord>({
  class: TelecomMasterRequestRecord,
  tableName: 'telecom_master_requests',
  properties: {
    id: { type: 'string', length: 255, primary: true },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, nullable: true, index: true },
    organizationName: { fieldName: 'organization_name', type: 'string', length: 255 },
    contactEmail: { fieldName: 'contact_email', type: 'string', length: 255 },
    applicationId: { fieldName: 'application_id', type: 'string', length: 255, nullable: true, index: true },
    applicationReference: { fieldName: 'application_reference', type: 'string', length: 64 },
    msisdn: { type: 'string', length: 32, nullable: true },
    simSerial: { fieldName: 'sim_serial', type: 'string', length: 64, nullable: true },
    numberType: { fieldName: 'number_type', type: 'string', length: 16, default: 'new' },
    status: { type: 'string', length: 32, default: 'not_selected' },
    mtnReference: { fieldName: 'mtn_reference', type: 'string', length: 128, nullable: true },
    failureReason: { fieldName: 'failure_reason', type: 'text', nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class TelecomMasterEventRecord {
  id!: string;
  requestId!: string;
  action!: string;
  detail!: string | null;
  fromStatus!: string | null;
  toStatus!: string | null;
  actorId!: string | null;
  createdAt!: Date;
}

export const TelecomMasterEventRecordSchema = new EntitySchema<TelecomMasterEventRecord>({
  class: TelecomMasterEventRecord,
  tableName: 'telecom_master_events',
  properties: {
    id: { type: 'string', length: 255, primary: true },
    requestId: { fieldName: 'request_id', type: 'string', length: 255, index: true },
    action: { type: 'string', length: 64 },
    detail: { type: 'text', nullable: true },
    fromStatus: { fieldName: 'from_status', type: 'string', length: 32, nullable: true },
    toStatus: { fieldName: 'to_status', type: 'string', length: 32, nullable: true },
    actorId: { fieldName: 'actor_id', type: 'string', length: 255, nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
  },
});

export class TenantWalletRecord {
  tenantId!: string;
  balanceKobo!: number;
  currency!: string;
  creditEnabled!: boolean;
  creditLimitKobo?: number | null;
  lowBalanceThresholdKobo!: number;
  updatedAt!: Date;
}

export const TenantWalletRecordSchema = new EntitySchema<TenantWalletRecord>({
  class: TenantWalletRecord,
  tableName: 'tenant_wallets',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    balanceKobo: { fieldName: 'balance_kobo', type: 'bigint', default: 0 },
    currency: { type: 'string', length: 8, default: 'NGN' },
    creditEnabled: { fieldName: 'credit_enabled', type: 'boolean', default: false },
    // Null means unlimited, never zero. Zero is a real setting meaning no
    // headroom at all.
    creditLimitKobo: { fieldName: 'credit_limit_kobo', type: 'bigint', nullable: true },
    lowBalanceThresholdKobo: {
      fieldName: 'low_balance_threshold_kobo',
      type: 'bigint',
      default: 0,
    },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class WalletTopUpRecord {
  id!: string;
  tenantId!: string;
  amountKobo!: number;
  provider!: string;
  mobileNumber!: string;
  status!: string;
  reference!: string | null;
  settledAt!: Date | null;
  createdAt!: Date;
}

export const WalletTopUpRecordSchema = new EntitySchema<WalletTopUpRecord>({
  class: WalletTopUpRecord,
  tableName: 'wallet_top_ups',
  properties: {
    id: { type: 'string', primary: true },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
    amountKobo: { fieldName: 'amount_kobo', type: 'bigint' },
    provider: { type: 'string', length: 64 },
    mobileNumber: { fieldName: 'mobile_number', type: 'string', length: 32 },
    status: { type: 'string', length: 32, default: 'pending' },
    reference: { type: 'string', length: 255, nullable: true },
    settledAt: { fieldName: 'settled_at', type: 'datetime', nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
  },
});

export class WalletLedgerEntryRecord {
  id!: string;
  seq!: number;
  tenantId!: string;
  direction!: string;
  category!: string;
  amountKobo!: number;
  balanceAfterKobo!: number;
  unitRateKobo!: number;
  quantity!: number;
  reason!: string;
  reference!: string | null;
  idempotencyKey!: string | null;
  createdAt!: Date;
}

export const WalletLedgerEntryRecordSchema = new EntitySchema<WalletLedgerEntryRecord>({
  class: WalletLedgerEntryRecord,
  tableName: 'wallet_ledger_entries',
  properties: {
    id: { type: 'string', primary: true },
    seq: { type: 'bigint', autoincrement: true, nullable: true },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
    direction: { type: 'string', length: 16 },
    category: { type: 'string', length: 32 },
    amountKobo: { fieldName: 'amount_kobo', type: 'bigint' },
    balanceAfterKobo: { fieldName: 'balance_after_kobo', type: 'bigint' },
    unitRateKobo: { fieldName: 'unit_rate_kobo', type: 'bigint', default: 0 },
    quantity: { type: 'number', default: 1 },
    reason: { type: 'string', length: 255 },
    reference: { type: 'string', length: 255, nullable: true },
    idempotencyKey: { fieldName: 'idempotency_key', type: 'string', length: 160, nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
  },
});

export class SpendingLimitSettingsRecord {
  tenantId!: string;
  enabled!: boolean;
  monthlyLimitKobo!: number;
  spentThisMonthKobo!: number;
  resetDayOfMonth!: number;
  alertEmail!: string | null;
  notifyAtPercentages!: number[];
  windowStartedOn!: string | null;
  notifiedPercentages!: number[];
  updatedAt!: Date;
}

export const SpendingLimitSettingsRecordSchema = new EntitySchema<SpendingLimitSettingsRecord>({
  class: SpendingLimitSettingsRecord,
  tableName: 'spending_limit_settings',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    enabled: { type: 'boolean', default: false },
    monthlyLimitKobo: { fieldName: 'monthly_limit_kobo', type: 'bigint', default: 0 },
    spentThisMonthKobo: { fieldName: 'spent_this_month_kobo', type: 'bigint', default: 0 },
    resetDayOfMonth: { fieldName: 'reset_day_of_month', type: 'number', default: 1 },
    alertEmail: { fieldName: 'alert_email', type: 'string', length: 255, nullable: true },
    notifyAtPercentages: { fieldName: 'notify_at_percentages', type: 'json' },
    windowStartedOn: { fieldName: 'window_started_on', type: 'string', length: 10, nullable: true },
    notifiedPercentages: { fieldName: 'notified_percentages', type: 'json' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class AutoTopUpSettingsRecord {
  tenantId!: string;
  enabled!: boolean;
  thresholdKobo!: number;
  topupAmountKobo!: number;
  paymentProvider!: string;
  mobileNumber!: string | null;
  updatedAt!: Date;
}

export const AutoTopUpSettingsRecordSchema = new EntitySchema<AutoTopUpSettingsRecord>({
  class: AutoTopUpSettingsRecord,
  tableName: 'auto_topup_settings',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    enabled: { type: 'boolean', default: false },
    thresholdKobo: { fieldName: 'threshold_kobo', type: 'bigint', default: 0 },
    topupAmountKobo: { fieldName: 'topup_amount_kobo', type: 'bigint', default: 0 },
    paymentProvider: { fieldName: 'payment_provider', type: 'string', length: 64, default: 'MTN_MOMO' },
    mobileNumber: { fieldName: 'mobile_number', type: 'string', length: 32, nullable: true },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class BundleAllocationRecord {
  id!: string;
  tenantId!: string;
  mobileNumber!: string;
  bundleId!: string;
  dataUsedMb!: number;
  dataTotalMb!: number;
  activatedAt!: Date | null;
  expiresAt!: Date | null;
  status!: string;
  paymentReference!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const BundleAllocationRecordSchema = new EntitySchema<BundleAllocationRecord>({
  class: BundleAllocationRecord,
  tableName: 'bundle_allocations',
  properties: {
    id: { type: 'string', primary: true },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
    mobileNumber: { fieldName: 'mobile_number', type: 'string', length: 32 },
    bundleId: { fieldName: 'bundle_id', type: 'string', length: 255 },
    dataUsedMb: { fieldName: 'data_used_mb', type: 'number', columnType: 'numeric(12,2)', default: 0 },
    dataTotalMb: { fieldName: 'data_total_mb', type: 'number', columnType: 'numeric(12,2)', default: 0 },
    activatedAt: { fieldName: 'activated_at', type: 'datetime', nullable: true },
    expiresAt: { fieldName: 'expires_at', type: 'datetime', nullable: true },
    status: { type: 'string', length: 32, default: 'pending' },
    paymentReference: { fieldName: 'payment_reference', type: 'string', length: 255, nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class BundleTransactionRecord {
  id!: string;
  tenantId!: string;
  mobileNumber!: string;
  bundleId!: string;
  amountKobo!: number;
  status!: string;
  paymentReference!: string | null;
  failureReason!: string | null;
  createdAt!: Date;
}

export const BundleTransactionRecordSchema = new EntitySchema<BundleTransactionRecord>({
  class: BundleTransactionRecord,
  tableName: 'bundle_transactions',
  properties: {
    id: { type: 'string', primary: true },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
    mobileNumber: { fieldName: 'mobile_number', type: 'string', length: 32 },
    bundleId: { fieldName: 'bundle_id', type: 'string', length: 255 },
    amountKobo: { fieldName: 'amount_kobo', type: 'bigint' },
    status: { type: 'string', length: 32, default: 'pending' },
    paymentReference: { fieldName: 'payment_reference', type: 'string', length: 255, nullable: true },
    failureReason: { fieldName: 'failure_reason', type: 'text', nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()', index: true },
  },
});
