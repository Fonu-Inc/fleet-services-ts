import { EntitySchema } from '@mikro-orm/core';

type ThemedColorRecord = { dark: string; light: string };

export class OrganizationSettingsRecord {
  tenantId!: string;
  branding!: {
    organizationName: string;
    contactEmail: string | null;
    billingEmail: string | null;
    phoneNumber: string | null;
    address: string | null;
    state?: string | null;
    city?: string | null;
    logoUrl: string | null;
    profilePictureUrl: string | null;
    primaryColor: ThemedColorRecord | null;
    secondaryColor: ThemedColorRecord | null;
    accentColor: ThemedColorRecord | null;
    successColor: ThemedColorRecord | null;
    warningColor: ThemedColorRecord | null;
    destructiveColor: ThemedColorRecord | null;
    sidebarBackground: ThemedColorRecord | null;
    sidebarText: ThemedColorRecord | null;
    sidebarAccent: ThemedColorRecord | null;
  };
  defaults!: {
    timezone: string;
    language: string;
    currency: string;
    dateFormat: 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD';
    weekStartsOn: 'monday' | 'sunday';
  };
  security!: { sessionTimeoutMinutes?: number | null };
  updatedAt!: Date;
}

export const OrganizationSettingsRecordSchema =
  new EntitySchema<OrganizationSettingsRecord>({
    class: OrganizationSettingsRecord,
    tableName: 'auth_organization_settings',
    properties: {
      tenantId: { type: 'string', primary: true },
      branding: { type: 'json' },
      defaults: { type: 'json' },
      security: { type: 'json' },
      updatedAt: {
        type: 'datetime',
        onUpdate: () => new Date(),
        defaultRaw: 'now()',
      },
    },
  });

export class AiGovernanceRecord {
  id!: string;
  matchingEnabled!: boolean;
  providers!: unknown;
  rateLimits!: unknown;
  dataProtection!: unknown;
  updatedByUserId!: string | null;
  updatedAt!: Date;
}

export const AiGovernanceRecordSchema = new EntitySchema<AiGovernanceRecord>({
  class: AiGovernanceRecord,
  tableName: 'ai_governance_settings',
  properties: {
    id: { type: 'string', primary: true },
    matchingEnabled: { fieldName: 'matching_enabled', type: 'boolean', default: false },
    providers: { type: 'json', defaultRaw: "'[]'" },
    rateLimits: { fieldName: 'rate_limits', type: 'json', defaultRaw: "'{}'" },
    dataProtection: { fieldName: 'data_protection', type: 'json', defaultRaw: "'{}'" },
    updatedByUserId: { fieldName: 'updated_by_user_id', type: 'string', length: 64, nullable: true },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class AiRequestLogRecord {
  id!: string;
  tenantId!: string;
  provider!: string;
  model!: string;
  feature!: string;
  promptTokens!: number;
  completionTokens!: number;
  totalTokens!: number;
  latencyMs!: number;
  succeeded!: boolean;
  errorMessage!: string | null;
  promptBody!: string | null;
  responseBody!: string | null;
  createdAt!: Date;
}

export const AiRequestLogRecordSchema = new EntitySchema<AiRequestLogRecord>({
  class: AiRequestLogRecord,
  tableName: 'ai_request_log',
  properties: {
    id: { type: 'string', primary: true },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64 },
    provider: { type: 'string', length: 32 },
    model: { type: 'string', length: 96 },
    feature: { type: 'string', length: 64 },
    promptTokens: { fieldName: 'prompt_tokens', type: 'number', default: 0 },
    completionTokens: { fieldName: 'completion_tokens', type: 'number', default: 0 },
    totalTokens: { fieldName: 'total_tokens', type: 'number', default: 0 },
    latencyMs: { fieldName: 'latency_ms', type: 'number', default: 0 },
    succeeded: { type: 'boolean', default: true },
    errorMessage: { fieldName: 'error_message', type: 'text', nullable: true },
    promptBody: { fieldName: 'prompt_body', type: 'text', nullable: true },
    responseBody: { fieldName: 'response_body', type: 'text', nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
  },
  indexes: [
    { properties: ['tenantId', 'createdAt'] },
    { properties: ['provider', 'createdAt'] },
    { properties: ['createdAt'] },
  ],
});

export class SystemSettingsRecord {
  id!: string;
  platformName!: string;
  supportEmail!: string;
  profile?: Record<string, unknown> | null;
  support?: Record<string, unknown> | null;
  defaults!: {
    timezone: string;
    language: string;
  };
  features!: {
    allowNewTenantRegistration: boolean;
    maintenanceMode: boolean;
    enableBetaFeatures: boolean;
  };
  retention!: {
    gpsDataRetentionDays: number;
    logRetentionDays: number;
    backupFrequency: 'hourly' | 'daily' | 'weekly';
  };
  security?: {
    requireTwoFactor: boolean;
    sessionTimeoutMinutes: number;
    mobileSessionIdleDays?: number;
    auditLogging: boolean;
  } | null;
  updatedByUserId!: string | null;
  updatedAt!: Date;
}

export const SystemSettingsRecordSchema =
  new EntitySchema<SystemSettingsRecord>({
    class: SystemSettingsRecord,
    tableName: 'system_settings',
    properties: {
      id: { type: 'string', primary: true },
      platformName: {
        fieldName: 'platform_name',
        type: 'string',
        length: 160,
      },
      supportEmail: {
        fieldName: 'support_email',
        type: 'string',
        length: 255,
      },
      profile: { type: 'json', nullable: true },
      support: { type: 'json', nullable: true },
      defaults: { type: 'json' },
      features: { type: 'json' },
      retention: { type: 'json' },
      security: { type: 'json', nullable: true },
      updatedByUserId: {
        fieldName: 'updated_by_user_id',
        type: 'string',
        length: 64,
        nullable: true,
      },
      updatedAt: {
        fieldName: 'updated_at',
        type: 'datetime',
        onUpdate: () => new Date(),
        defaultRaw: 'now()',
      },
    },
  });

export class PlatformAlertSettingRecord {
  alertType!: string;
  enabled!: boolean;
  channels!: unknown[];
  recipients!: unknown[];
  minSeverity!: string;
  updatedAt!: Date;
  updatedBy!: string | null;
}

export const PlatformAlertSettingRecordSchema =
  new EntitySchema<PlatformAlertSettingRecord>({
    class: PlatformAlertSettingRecord,
    tableName: 'platform_alert_settings',
    properties: {
      alertType: { fieldName: 'alert_type', type: 'string', length: 64, primary: true },
      enabled: { type: 'boolean', defaultRaw: 'true' },
      channels: { type: 'json', defaultRaw: "'[]'" },
      recipients: { type: 'json', defaultRaw: "'[]'" },
      minSeverity: { fieldName: 'min_severity', type: 'string', length: 16, defaultRaw: "'high'" },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
      updatedBy: { fieldName: 'updated_by', type: 'string', length: 128, nullable: true },
    },
  });

export class PlatformIntegrationCredentialRecord {
  serviceKey!: string;
  category!: string;
  enabled!: boolean;
  secretCiphertext!: string | null;
  secretPreview!: string | null;
  config!: Record<string, unknown>;
  status!: string;
  lastTestedAt!: Date | null;
  lastError!: string | null;
  updatedAt!: Date;
}

export const PlatformIntegrationCredentialRecordSchema = new EntitySchema<PlatformIntegrationCredentialRecord>({
  class: PlatformIntegrationCredentialRecord,
  tableName: 'platform_integration_credentials',
  properties: {
    serviceKey: { fieldName: 'service_key', type: 'string', primary: true, length: 80 },
    category: { type: 'string', length: 64 },
    enabled: { type: 'boolean', default: true },
    secretCiphertext: { fieldName: 'secret_ciphertext', type: 'text', nullable: true },
    secretPreview: { fieldName: 'secret_preview', type: 'string', length: 32, nullable: true },
    config: { type: 'json', defaultRaw: "'{}'" },
    status: { type: 'string', length: 32 },
    lastTestedAt: { fieldName: 'last_tested_at', type: 'datetime', nullable: true },
    lastError: { fieldName: 'last_error', type: 'text', nullable: true },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', defaultRaw: 'now()' },
  },
  indexes: [{ properties: ['category'] }, { properties: ['enabled'] }],
});

export class SystemFeatureFlagRecord {
  id!: string;
  scope!: string;
  tenantId!: string | null;
  featureKey!: string;
  featureName!: string;
  featureDescription!: string | null;
  parentKeys!: string[];
  planCodes!: string[] | null;
  isEnabled!: boolean;
  rolloutPercentage!: number;
  category!: string;
  phase!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const SystemFeatureFlagRecordSchema =
  new EntitySchema<SystemFeatureFlagRecord>({
    class: SystemFeatureFlagRecord,
    tableName: 'system_feature_flags',
    properties: {
      id: { type: 'string', primary: true },
      scope: { type: 'string', length: 32, default: 'platform' },
      tenantId: {
        fieldName: 'tenant_id',
        type: 'string',
        length: 64,
        nullable: true,
      },
      featureKey: {
        fieldName: 'feature_key',
        type: 'string',
        length: 120,
        unique: true,
      },
      featureName: {
        fieldName: 'feature_name',
        type: 'string',
        length: 160,
      },
      featureDescription: {
        fieldName: 'feature_description',
        type: 'text',
        nullable: true,
      },
      parentKeys: { fieldName: 'parent_keys', type: 'json', defaultRaw: "'[]'" },
      planCodes: { fieldName: 'plan_codes', type: 'json', nullable: true },
      isEnabled: {
        fieldName: 'is_enabled',
        type: 'boolean',
        default: false,
      },
      rolloutPercentage: {
        fieldName: 'rollout_percentage',
        type: 'number',
        default: 100,
      },
      category: { type: 'string', length: 64 },
      phase: { type: 'string', length: 32, nullable: true },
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
    indexes: [
      { properties: ['scope'] },
      { properties: ['category'] },
      { properties: ['phase'] },
    ],
  });
