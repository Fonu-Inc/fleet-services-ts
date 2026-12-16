import { EntitySchema } from '@mikro-orm/core';

export class SystemDeviceModelRecord {
  id!: string;
  manufacturer!: string;
  model!: string;
  deviceType!: string | null;
  protocolType!: string;
  defaultPort!: number | null;
  supportedFeatures!: string[];
  status!: string;
  configurationInstructions!: string | null;
  smsCommands!: string[];
  wiringNotes!: string | null;
  diagramUrls!: string[];
  createdByUserId!: string;
  createdAt!: Date;
  updatedAt!: Date;
}

export const SystemDeviceModelRecordSchema =
  new EntitySchema<SystemDeviceModelRecord>({
    class: SystemDeviceModelRecord,
    tableName: 'system_device_models',
    properties: {
      id: { type: 'string', primary: true },
      manufacturer: { type: 'string', length: 120 },
      model: { type: 'string', length: 120 },
      deviceType: { fieldName: 'device_type', type: 'string', length: 80, nullable: true },
      protocolType: { fieldName: 'protocol_type', type: 'string', length: 16 },
      defaultPort: {
        fieldName: 'default_port',
        type: 'number',
        nullable: true,
      },
      supportedFeatures: {
        fieldName: 'supported_features',
        type: 'json',
        defaultRaw: "'[]'",
      },
      status: { type: 'string', length: 32, default: 'supported' },
      configurationInstructions: {
        fieldName: 'configuration_instructions',
        type: 'text',
        nullable: true,
      },
      smsCommands: {
        fieldName: 'sms_commands',
        type: 'json',
        defaultRaw: "'[]'",
      },
      wiringNotes: { fieldName: 'wiring_notes', type: 'text', nullable: true },
      diagramUrls: {
        fieldName: 'diagram_urls',
        type: 'json',
        defaultRaw: "'[]'",
      },
      createdByUserId: {
        fieldName: 'created_by_user_id',
        type: 'string',
        length: 64,
      },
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
      { properties: ['manufacturer'] },
      { properties: ['status'] },
      { properties: ['createdAt'] },
      { properties: ['updatedAt'] },
    ],
    uniques: [{ properties: ['manufacturer', 'model'] }],
  });

export class IotSimRecord {
  id!: string;
  iccid!: string | null;
  imsi!: string | null;
  msisdn!: string | null;
  carrier!: string;
  plan!: string;
  status!: string;
  tenantId!: string | null;
  deviceId!: string | null;
  deviceName!: string | null;
  deviceImei!: string | null;
  deviceType!: string | null;
  vehicleId!: string | null;
  suspensionReason!: string | null;
  suspensionCause?: string | null;
  preSuspensionStatus?: string | null;
  notes!: string | null;
  dataUsageMb!: number;
  dataLimitMb!: number;
  smsUsage!: number;
  smsLimit!: number;
  monthlyCostNgn!: number;
  activationDate!: Date | null;
  expiryDate!: Date | null;
  lastActivity!: Date | null;
  signalStrength!: number | null;
  networkType!: string | null;
  roaming!: boolean;
  usageReportedAt?: Date | null;
  fonuSimId!: string | null;
  fonuStatus!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const IotSimRecordSchema = new EntitySchema<IotSimRecord>({
  class: IotSimRecord,
  tableName: 'iot_sims',
  properties: {
    id: { type: 'string', primary: true },
    iccid: { type: 'string', length: 32, unique: true, nullable: true },
    imsi: { type: 'string', length: 32, nullable: true },
    msisdn: { type: 'string', length: 32, nullable: true },
    carrier: { type: 'string', length: 64 },
    plan: { type: 'string', length: 32, default: 'iot_basic' },
    status: { type: 'string', length: 16, default: 'registered' },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, nullable: true, index: true },
    deviceId: { fieldName: 'device_id', type: 'string', length: 64, nullable: true },
    deviceName: { fieldName: 'device_name', type: 'string', length: 255, nullable: true },
    deviceImei: { fieldName: 'device_imei', type: 'string', length: 64, nullable: true },
    deviceType: { fieldName: 'device_type', type: 'string', length: 64, nullable: true },
    vehicleId: { fieldName: 'vehicle_id', type: 'string', length: 64, nullable: true },
    suspensionReason: { fieldName: 'suspension_reason', type: 'string', length: 255, nullable: true },
    suspensionCause: { fieldName: 'suspension_cause', type: 'string', length: 16, nullable: true },
    preSuspensionStatus: { fieldName: 'pre_suspension_status', type: 'string', length: 16, nullable: true },
    notes: { type: 'text', nullable: true },
    dataUsageMb: { fieldName: 'data_usage_mb', type: 'number', columnType: 'numeric(12,2)', default: 0 },
    dataLimitMb: { fieldName: 'data_limit_mb', type: 'number', columnType: 'numeric(12,2)', default: 0 },
    smsUsage: { fieldName: 'sms_usage', type: 'number', default: 0 },
    smsLimit: { fieldName: 'sms_limit', type: 'number', default: 0 },
    monthlyCostNgn: { fieldName: 'monthly_cost_ngn', type: 'number', columnType: 'numeric(12,2)', default: 0 },
    activationDate: { fieldName: 'activation_date', type: 'datetime', nullable: true },
    expiryDate: { fieldName: 'expiry_date', type: 'datetime', nullable: true },
    lastActivity: { fieldName: 'last_activity', type: 'datetime', nullable: true },
    signalStrength: { fieldName: 'signal_strength', type: 'number', nullable: true },
    networkType: { fieldName: 'network_type', type: 'string', length: 16, nullable: true },
    roaming: { type: 'boolean', default: false },
    usageReportedAt: { fieldName: 'usage_reported_at', type: 'datetime', nullable: true },
    fonuSimId: { fieldName: 'fonu_sim_id', type: 'string', length: 128, nullable: true },
    fonuStatus: { fieldName: 'fonu_status', type: 'string', length: 32, nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
  indexes: [
    { properties: ['status'] },
    { properties: ['carrier'] },
    { name: 'iot_sims_device_id_index', expression: 'create index "iot_sims_device_id_index" on "iot_sims" ("device_id") where "device_id" is not null' },
  ],
});

export class SimProvisioningRequestRecord {
  id!: string;
  tenantId!: string;
  tenantName!: string;
  requestType!: string;
  numberOfSims!: number;
  preferredOperator!: string;
  requestedPlan!: string;
  requestedDataLimitMb!: number;
  deploymentTimeline!: string | null;
  useCase!: string | null;
  deviceMappingData!: Record<string, unknown>[] | null;
  status!: string;
  approvedBy!: string | null;
  approvedByName!: string | null;
  approvedAt!: Date | null;
  rejectedReason!: string | null;
  fonuRequestId!: string | null;
  fonuResponse!: Record<string, unknown> | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const SimProvisioningRequestRecordSchema =
  new EntitySchema<SimProvisioningRequestRecord>({
    class: SimProvisioningRequestRecord,
    tableName: 'sim_provisioning_requests',
    properties: {
      id: { type: 'string', primary: true },
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
      tenantName: { fieldName: 'tenant_name', type: 'string', length: 160 },
      requestType: { fieldName: 'request_type', type: 'string', length: 32, default: 'activation' },
      numberOfSims: { fieldName: 'number_of_sims', type: 'number' },
      preferredOperator: { fieldName: 'preferred_operator', type: 'string', length: 64 },
      requestedPlan: { fieldName: 'requested_plan', type: 'string', length: 32 },
      requestedDataLimitMb: { fieldName: 'requested_data_limit_mb', type: 'number' },
      deploymentTimeline: { fieldName: 'deployment_timeline', type: 'string', length: 32, nullable: true },
      useCase: { fieldName: 'use_case', type: 'text', nullable: true },
      deviceMappingData: { fieldName: 'device_mapping_data', type: 'json', nullable: true },
      status: { type: 'string', length: 16, default: 'pending', index: true },
      approvedBy: { fieldName: 'approved_by', type: 'string', length: 64, nullable: true },
      approvedByName: { fieldName: 'approved_by_name', type: 'string', length: 160, nullable: true },
      approvedAt: { fieldName: 'approved_at', type: 'datetime', nullable: true },
      rejectedReason: { fieldName: 'rejected_reason', type: 'text', nullable: true },
      fonuRequestId: { fieldName: 'fonu_request_id', type: 'string', length: 128, nullable: true },
      fonuResponse: { fieldName: 'fonu_response', type: 'json', nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()', index: true },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

export class SimActivationBatchRecord {
  id!: string;
  requestId!: string | null;
  tenantId!: string;
  tenantName!: string;
  activationMode!: string;
  quantity!: number;
  operator!: string;
  requestedPlan!: string;
  dataLimitGb!: number;
  deviceMappingData!: Record<string, unknown>[] | null;
  status!: string;
  simsActivated!: number;
  simsFailed!: number;
  fonuResponse!: Record<string, unknown> | null;
  createdBy!: string | null;
  createdByName!: string | null;
  startedAt!: Date | null;
  completedAt!: Date | null;
  errorMessage!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const SimActivationBatchRecordSchema =
  new EntitySchema<SimActivationBatchRecord>({
    class: SimActivationBatchRecord,
    tableName: 'sim_activation_batches',
    properties: {
      id: { type: 'string', primary: true },
      requestId: { fieldName: 'request_id', type: 'string', length: 64, nullable: true, index: true },
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
      tenantName: { fieldName: 'tenant_name', type: 'string', length: 160 },
      activationMode: { fieldName: 'activation_mode', type: 'string', length: 16, default: 'bulk' },
      quantity: { type: 'number' },
      operator: { type: 'string', length: 64 },
      requestedPlan: { fieldName: 'requested_plan', type: 'string', length: 32 },
      dataLimitGb: { fieldName: 'data_limit_gb', type: 'number', columnType: 'numeric(8,2)', default: 1 },
      deviceMappingData: { fieldName: 'device_mapping_data', type: 'json', nullable: true },
      status: { type: 'string', length: 32, default: 'pending', index: true },
      simsActivated: { fieldName: 'sims_activated', type: 'number', default: 0 },
      simsFailed: { fieldName: 'sims_failed', type: 'number', default: 0 },
      fonuResponse: { fieldName: 'fonu_response', type: 'json', nullable: true },
      createdBy: { fieldName: 'created_by', type: 'string', length: 64, nullable: true },
      createdByName: { fieldName: 'created_by_name', type: 'string', length: 160, nullable: true },
      startedAt: { fieldName: 'started_at', type: 'datetime', nullable: true },
      completedAt: { fieldName: 'completed_at', type: 'datetime', nullable: true },
      errorMessage: { fieldName: 'error_message', type: 'text', nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

export class DeviceMappingFileRecord {
  id!: string;
  tenantId!: string;
  fileKey!: string;
  rowCount!: number;
  errors!: Array<{ row: number; field?: string; message: string }> | null;
  createdAt!: Date;
}

export const DeviceMappingFileRecordSchema = new EntitySchema<DeviceMappingFileRecord>({
  class: DeviceMappingFileRecord,
  tableName: 'device_mapping_files',
  properties: {
    id: { type: 'string', primary: true },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
    fileKey: { fieldName: 'file_key', type: 'string', length: 512 },
    rowCount: { fieldName: 'row_count', type: 'number', default: 0 },
    errors: { type: 'json', nullable: true },
    createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
  },
});
