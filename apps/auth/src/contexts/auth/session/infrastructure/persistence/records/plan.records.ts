import { EntitySchema } from '@mikro-orm/core';

export class CommunicationRateRecord {
  id!: string;
  channel!: string;
  unit!: string;
  rateKobo!: number;
  enabled!: boolean;
  description!: string;
  effectiveFrom!: Date;
  createdBy!: string | null;
  createdAt!: Date;
}

export const CommunicationRateRecordSchema = new EntitySchema<CommunicationRateRecord>({
  class: CommunicationRateRecord,
  tableName: 'communication_rates',
  properties: {
    id: { type: 'string', primary: true },
    channel: { type: 'string', length: 32, index: true },
    unit: { type: 'string', length: 32 },
    rateKobo: { fieldName: 'rate_kobo', type: 'bigint' },
    enabled: { type: 'boolean', defaultRaw: 'true' },
    description: { type: 'string', length: 255, defaultRaw: "''" },
    effectiveFrom: { fieldName: 'effective_from', type: 'datetime', defaultRaw: 'now()' },
    createdBy: { fieldName: 'created_by', type: 'string', length: 128, nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
  },
});

export class PlanEntitlementRecord {
  planCode!: string;
  paymentModel!: string;
  inheritsFromCode!: string | null;
  quotas!: Record<string, unknown>;
  limitBehaviour!: Record<string, unknown>;
  features!: unknown[];
  allowances!: unknown[];
  availableFor!: unknown[];
  trialDays!: number;
  updatedAt!: Date;
  updatedBy!: string | null;
}

export const PlanEntitlementRecordSchema = new EntitySchema<PlanEntitlementRecord>({
  class: PlanEntitlementRecord,
  tableName: 'plan_entitlements',
  properties: {
    planCode: { fieldName: 'plan_code', type: 'string', length: 80, primary: true },
    paymentModel: { fieldName: 'payment_model', type: 'string', length: 16, defaultRaw: "'prepaid'" },
    inheritsFromCode: { fieldName: 'inherits_from_code', type: 'string', length: 80, nullable: true },
    quotas: { type: 'json', defaultRaw: "'{}'" },
    limitBehaviour: { fieldName: 'limit_behaviour', type: 'json', defaultRaw: "'{}'" },
    features: { type: 'json', defaultRaw: "'[]'" },
    allowances: { type: 'json', defaultRaw: "'[]'" },
    availableFor: { fieldName: 'available_for', type: 'json', defaultRaw: "'[]'" },
    trialDays: { fieldName: 'trial_days', type: 'number', defaultRaw: '0' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    updatedBy: { fieldName: 'updated_by', type: 'string', length: 128, nullable: true },
  },
});

export class TenantUsageAllowanceRecord {
  tenantId!: string;
  item!: string;
  billingMonth!: string;
  used!: number;
  updatedAt!: Date;
}

export const TenantUsageAllowanceRecordSchema = new EntitySchema<TenantUsageAllowanceRecord>({
  class: TenantUsageAllowanceRecord,
  tableName: 'tenant_usage_allowance',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    item: { type: 'string', length: 32, primary: true },
    billingMonth: { fieldName: 'billing_month', type: 'string', length: 7, primary: true },
    used: { type: 'bigint', defaultRaw: '0' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class TenantStorageUsageRecord {
  tenantId!: string;
  source!: string;
  bytesUsed!: number;
  reconciledAt!: Date | null;
  updatedAt!: Date;
}

export const TenantStorageUsageRecordSchema = new EntitySchema<TenantStorageUsageRecord>({
  class: TenantStorageUsageRecord,
  tableName: 'tenant_storage_usage',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    source: { type: 'string', length: 32, primary: true },
    bytesUsed: { fieldName: 'bytes_used', type: 'bigint', defaultRaw: '0' },
    reconciledAt: { fieldName: 'reconciled_at', type: 'datetime', nullable: true },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class OrganisationUpgradeRequestRecord {
  id!: string;
  tenantId!: string;
  fromOrganisationType!: string;
  toOrganisationType!: string;
  reason!: string;
  statedVehicleCount!: number;
  status!: string;
  requestedBy!: string;
  requestedAt!: Date;
  reviewedBy!: string | null;
  reviewedAt!: Date | null;
  reviewerNotes!: string | null;
  vehicleCountAtReview!: number | null;
  targetPlanCode!: string | null;
}

export const OrganisationUpgradeRequestRecordSchema =
  new EntitySchema<OrganisationUpgradeRequestRecord>({
    class: OrganisationUpgradeRequestRecord,
    tableName: 'organisation_upgrade_requests',
    properties: {
      id: { type: 'string', primary: true },
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
      fromOrganisationType: { fieldName: 'from_organisation_type', type: 'string', length: 32 },
      toOrganisationType: { fieldName: 'to_organisation_type', type: 'string', length: 32 },
      reason: { type: 'text' },
      statedVehicleCount: { fieldName: 'stated_vehicle_count', type: 'number', defaultRaw: '0' },
      status: { type: 'string', length: 16, defaultRaw: "'pending'" },
      requestedBy: { fieldName: 'requested_by', type: 'string', length: 128 },
      requestedAt: { fieldName: 'requested_at', type: 'datetime', defaultRaw: 'now()' },
      reviewedBy: { fieldName: 'reviewed_by', type: 'string', length: 128, nullable: true },
      reviewedAt: { fieldName: 'reviewed_at', type: 'datetime', nullable: true },
      reviewerNotes: { fieldName: 'reviewer_notes', type: 'text', nullable: true },
      vehicleCountAtReview: { fieldName: 'vehicle_count_at_review', type: 'number', nullable: true },
      targetPlanCode: { fieldName: 'target_plan_code', type: 'string', length: 32, nullable: true },
    },
  });

export class SystemSubscriptionPlanRecord {
  id!: string;
  code!: string;
  tier!: string;
  name!: string;
  description!: string;
  monthlyPriceNgn!: number | null;
  yearlyMonthlyEquivalentNgn!: number | null;
  yearlyDiscountPercent!: number | null;
  maxActiveVehicles!: number | null;
  maxUsers!: number | null;
  customPricing!: boolean;
  trialDays!: number | null;
  badge!: string | null;
  ctaLabel!: string;
  features!: string[];
  isActive!: boolean;
  createdAt!: Date;
  updatedAt!: Date;
}

export const SystemSubscriptionPlanRecordSchema =
  new EntitySchema<SystemSubscriptionPlanRecord>({
    class: SystemSubscriptionPlanRecord,
    tableName: 'system_subscription_plans',
    properties: {
      id: { type: 'string', primary: true },
      code: { type: 'string', length: 80, unique: true },
      tier: { type: 'string', length: 32 },
      name: { type: 'string', length: 120 },
      description: { type: 'string', length: 255 },
      monthlyPriceNgn: {
        fieldName: 'monthly_price_ngn',
        type: 'number',
        nullable: true,
      },
      yearlyMonthlyEquivalentNgn: {
        fieldName: 'yearly_monthly_equivalent_ngn',
        type: 'number',
        nullable: true,
      },
      yearlyDiscountPercent: {
        fieldName: 'yearly_discount_percent',
        type: 'number',
        nullable: true,
      },
      maxActiveVehicles: {
        fieldName: 'max_active_vehicles',
        type: 'number',
        nullable: true,
      },
      maxUsers: {
        fieldName: 'max_users',
        type: 'number',
        nullable: true,
      },
      customPricing: {
        fieldName: 'custom_pricing',
        type: 'boolean',
        default: false,
      },
      trialDays: { fieldName: 'trial_days', type: 'number', nullable: true },
      badge: { type: 'string', length: 64, nullable: true },
      ctaLabel: { fieldName: 'cta_label', type: 'string', length: 120 },
      features: { type: 'json', defaultRaw: "'[]'" },
      isActive: { fieldName: 'is_active', type: 'boolean', default: true },
      createdAt: {
        fieldName: 'created_at',
        type: 'datetime',
        defaultRaw: 'now()',
      },
      updatedAt: {
        fieldName: 'updated_at',
        type: 'datetime',
        onUpdate: () => new Date(),
        defaultRaw: 'now()',
      },
    },
    indexes: [{ properties: ['tier'] }, { properties: ['isActive'] }],
  });
