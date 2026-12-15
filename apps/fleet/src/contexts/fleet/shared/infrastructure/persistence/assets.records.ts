import { EntitySchema } from "@mikro-orm/core";
import type { DeviceSetupRequestCharges } from "@shared/devices";

export class VehicleRecord {
  id!: string;
  plateNumber!: string;
  registrationNumber?: string | null;
  vin?: string | null;
  make?: string | null;
  model!: string;
  year?: number | null;
  type?: string | null;
  fuelType?: string | null;
  capacity?: number | null;
  capacityUnit?: string | null;
  engineNumber?: string | null;
  color?: string | null;
  engineCapacityCc?: number | null;
  purchaseType?: string | null;
  tenantId!: string;
  status!: string;
  assignedDriverId?: string | null;
  ownerOperatorId?: string | null;
  gpsImei?: string | null;
  gpsManufacturer?: string | null;
  gpsModel?: string | null;
  gpsFirmwareVersion?: string | null;
  gpsDeviceId?: string | null;
  gpsProvider?: string | null;
  gpsSerialNumber?: string | null;
  gpsInstalledAt?: Date | null;
  holdCause?: string | null;
  heldAt?: Date | null;
  holdReason?: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class DriverRecord {
  id!: string;
  name!: string;
  phone?: string | null;
  email?: string | null;
  licenseNumber!: string;
  licenseExpiryDate?: string | null;
  tenantId!: string;
  status!: string;
  communicationPreference?: string | null;
  assignedVehicleId?: string | null;
  whatsappNumber?: string | null;
  smsNumber?: string | null;
  voiceNumber?: string | null;
  performanceScore?: number | null;
  performanceJobsScored?: number | null;
  performanceScoredAt?: Date | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export class DeviceRecord {
  id!: string;
  imei!: string;
  name?: string | null;
  manufacturer!: string;
  model!: string;
  firmwareVersion!: string;
  tenantId!: string;
  status!: string;
  lifecycleStatus!: string;
  vehicleId?: string | null;
  signalStrength?: number | null;
  batteryLevel?: number | null;
  lastSeen?: Date | null;
  assignedAt?: Date | null;
  protocol?: string | null;
  port?: number | null;
  reportedProtocol?: string | null;
  configuredAt?: Date | null;
  verificationStatus?: string | null;
  verificationDeadline?: Date | null;
  verificationError?: string | null;
  verifiedAt?: Date | null;
  preSuspensionLifecycleStatus?: string | null;
  suspendedAt?: Date | null;
  suspensionReason?: string | null;
  suspendedBy?: string | null;
  traccarDeviceId?: string | null;
  provisionStatus?: string | null;
  provisionAttempts?: number;
  provisionNextAttemptAt?: Date | null;
  provisionError?: string | null;
  holdCause?: string | null;
  heldAt?: Date | null;
  holdReason?: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const VehicleRecordSchema = new EntitySchema<VehicleRecord>({
  class: VehicleRecord,
  tableName: "fleet_vehicles",
  properties: {
    id: { type: "string", primary: true },
    plateNumber: { type: "string", length: 64 },
    registrationNumber: { fieldName: "registration_number", type: "string", length: 64, nullable: true },
    vin: { type: "string", length: 17, nullable: true },
    make: { type: "string", length: 64, nullable: true },
    model: { type: "string", length: 128 },
    year: { type: "integer", nullable: true },
    type: { type: "string", length: 32, nullable: true },
    fuelType: { type: "string", length: 16, nullable: true },
    capacity: { type: "float", nullable: true },
    capacityUnit: { fieldName: "capacity_unit", type: "string", length: 16, nullable: true },
    engineNumber: { fieldName: "engine_number", type: "string", length: 50, nullable: true },
    color: { type: "string", length: 40, nullable: true },
    engineCapacityCc: { fieldName: "engine_capacity_cc", type: "integer", nullable: true },
    purchaseType: { fieldName: "purchase_type", type: "string", length: 8, nullable: true },
    tenantId: { type: "string", length: 64 },
    status: { type: "string", length: 16, defaultRaw: "'active'" },
    assignedDriverId: { type: "string", length: 64, nullable: true },
    ownerOperatorId: { type: "string", length: 64, nullable: true },
    gpsImei: { type: "string", length: 32, nullable: true },
    gpsManufacturer: { type: "string", length: 64, nullable: true },
    gpsModel: { type: "string", length: 64, nullable: true },
    gpsFirmwareVersion: { type: "string", length: 32, nullable: true },
    gpsDeviceId: { type: "string", length: 128, nullable: true },
    gpsProvider: { type: "string", length: 128, nullable: true },
    gpsSerialNumber: { type: "string", length: 128, nullable: true },
    gpsInstalledAt: { type: "datetime", nullable: true },
    holdCause: { fieldName: "hold_cause", type: "string", length: 16, nullable: true },
    heldAt: { fieldName: "held_at", type: "datetime", nullable: true },
    holdReason: { fieldName: "hold_reason", type: "text", nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: {
      type: "datetime",
      onUpdate: () => new Date(),
      defaultRaw: "now()",
    },
  },
  indexes: [
    { properties: ["tenantId", "plateNumber"] },
    { properties: ["tenantId", "registrationNumber"] },
    { properties: ["tenantId", "status"] },
    { properties: ["tenantId", "vin"] },
    { properties: ["assignedDriverId"] },
    { properties: ["ownerOperatorId"] },
  ],
});

export const DriverRecordSchema = new EntitySchema<DriverRecord>({
  class: DriverRecord,
  tableName: "fleet_drivers",
  properties: {
    id: { type: "string", primary: true },
    name: { type: "string", length: 128 },
    phone: { type: "string", length: 32, nullable: true },
    email: { type: "string", length: 128, nullable: true },
    licenseNumber: { type: "string", length: 64 },
    licenseExpiryDate: { type: "string", length: 32, nullable: true },
    tenantId: { type: "string", length: 64 },
    status: { type: "string", length: 16, defaultRaw: "'active'" },
    communicationPreference: { type: "string", length: 16, nullable: true },
    assignedVehicleId: { type: "string", length: 64, nullable: true },
    whatsappNumber: { type: "string", length: 32, nullable: true },
    smsNumber: { type: "string", length: 32, nullable: true },
    voiceNumber: { type: "string", length: 32, nullable: true },
    performanceScore: { fieldName: "performance_score", type: "number", nullable: true },
    performanceJobsScored: { fieldName: "performance_jobs_scored", type: "number", nullable: true },
    performanceScoredAt: { fieldName: "performance_scored_at", type: "datetime", nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: {
      type: "datetime",
      onUpdate: () => new Date(),
      defaultRaw: "now()",
    },
  },
  indexes: [
    { properties: ["tenantId", "licenseNumber"] },
    { properties: ["tenantId", "status"] },
    { properties: ["assignedVehicleId"] },
  ],
});

export const DeviceRecordSchema = new EntitySchema<DeviceRecord>({
  class: DeviceRecord,
  tableName: "fleet_devices",
  properties: {
    id: { type: "string", primary: true },
    imei: { type: "string", length: 32 },
    name: { type: "string", length: 120, nullable: true },
    manufacturer: { type: "string", length: 64 },
    model: { type: "string", length: 64 },
    firmwareVersion: { type: "string", length: 32 },
    tenantId: { type: "string", length: 64 },
    status: { type: "string", length: 32, defaultRaw: "'registered'" },
    lifecycleStatus: { type: "string", length: 32, defaultRaw: "'registered'" },
    vehicleId: { type: "string", length: 64, nullable: true },
    signalStrength: { type: "integer", nullable: true },
    batteryLevel: { type: "integer", nullable: true },
    lastSeen: { type: "datetime", nullable: true },
    assignedAt: { type: "datetime", nullable: true },
    protocol: { type: "string", length: 16, nullable: true },
    port: { type: "integer", nullable: true },
    reportedProtocol: { type: "string", length: 32, nullable: true },
    configuredAt: { type: "datetime", nullable: true },
    verificationStatus: { type: "string", length: 16, nullable: true },
    verificationDeadline: { type: "datetime", nullable: true },
    verificationError: { type: "text", nullable: true },
    verifiedAt: { type: "datetime", nullable: true },
    preSuspensionLifecycleStatus: { type: "string", length: 32, nullable: true },
    suspendedAt: { type: "datetime", nullable: true },
    suspensionReason: { type: "string", length: 500, nullable: true },
    suspendedBy: { type: "string", length: 16, nullable: true },
    traccarDeviceId: { type: "string", length: 64, nullable: true },
    provisionStatus: { type: "string", length: 16, nullable: true, defaultRaw: "'pending'" },
    provisionAttempts: { type: "integer", defaultRaw: "0" },
    provisionNextAttemptAt: { type: "datetime", nullable: true },
    provisionError: { type: "string", length: 255, nullable: true },
    holdCause: { fieldName: "hold_cause", type: "string", length: 16, nullable: true },
    heldAt: { fieldName: "held_at", type: "datetime", nullable: true },
    holdReason: { fieldName: "hold_reason", type: "text", nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: {
      type: "datetime",
      onUpdate: () => new Date(),
      defaultRaw: "now()",
    },
  },
  indexes: [
    { properties: ["tenantId", "imei"], options: { unique: true } },
    { properties: ["tenantId", "status"] },
    { properties: ["tenantId", "lifecycleStatus"] },
    { properties: ["tenantId", "verificationStatus"] },
    { properties: ["verificationDeadline"] },
    { properties: ["vehicleId"] },
  ],
});

/**
 * Why a device failed verification, and what it actually sent.
 *
 * The raw payload is kept as text and never parsed on the way in. A device
 * that is misconfigured sends bytes we cannot read, and those bytes are the
 * only evidence of what is wrong with it.
 */
export class DeviceVerificationFailureRecord {
  id!: string;
  tenantId!: string;
  deviceId!: string;
  imei!: string;
  reason!: string;
  detail?: string | null;
  rawPayload?: string | null;
  sourceAddress?: string | null;
  createdAt!: Date;
}

export const DeviceVerificationFailureRecordSchema =
  new EntitySchema<DeviceVerificationFailureRecord>({
    class: DeviceVerificationFailureRecord,
    tableName: "fleet_device_verification_failures",
    properties: {
      id: { type: "string", primary: true },
      tenantId: { type: "string", length: 64 },
      deviceId: { type: "string", length: 64 },
      imei: { type: "string", length: 32 },
      reason: { type: "string", length: 64 },
      detail: { type: "text", nullable: true },
      rawPayload: { type: "text", nullable: true },
      sourceAddress: { type: "string", length: 64, nullable: true },
      createdAt: { type: "datetime", defaultRaw: "now()" },
    },
    indexes: [
      { properties: ["tenantId", "deviceId"] },
      { properties: ["createdAt"] },
    ],
  });

export class DeviceSetupRequestRecord {
  id!: string;
  tenantId!: string;
  requestedByUserId?: string | null;
  organisationName?: string | null;
  requestingEmail?: string | null;
  referenceNumber!: string;
  manufacturer?: string | null;
  model?: string | null;
  trackerType?: string | null;
  quantity!: number;
  simRequired!: boolean;
  carrierId?: string | null;
  planType?: string | null;
  bundleId?: string | null;
  vehicleId?: string | null;
  state?: string | null;
  city?: string | null;
  preferredDate?: string | null;
  preferredTime?: string | null;
  pickupLocationId?: string | null;
  useCase!: string;
  notes?: string | null;
  status!: string;
  timeline!: { status: string; at: string; note?: string | null }[];
  assignedTo?: string | null;
  charges?: DeviceSetupRequestCharges | null;
  decidedBy?: string | null;
  decidedAt?: Date | null;
  decisionReason?: string | null;
  receiptSentAt?: Date | null;
  bookingPromptSentAt?: Date | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const DeviceSetupRequestRecordSchema = new EntitySchema<DeviceSetupRequestRecord>({
  class: DeviceSetupRequestRecord,
  tableName: "fleet_device_setup_requests",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    requestedByUserId: { type: "string", length: 64, nullable: true },
    organisationName: { type: "string", length: 255, nullable: true },
    requestingEmail: { type: "string", length: 255, nullable: true },
    referenceNumber: { type: "string", length: 16, unique: true },
    manufacturer: { type: "string", length: 64, nullable: true },
    model: { type: "string", length: 64, nullable: true },
    trackerType: { type: "string", length: 32, nullable: true },
    quantity: { type: "integer", defaultRaw: "1" },
    simRequired: { type: "boolean", defaultRaw: "false" },
    carrierId: { type: "string", length: 64, nullable: true },
    planType: { type: "string", length: 32, nullable: true },
    bundleId: { type: "string", length: 64, nullable: true },
    vehicleId: { type: "string", length: 64, nullable: true },
    state: { type: "string", length: 64, nullable: true },
    city: { type: "string", length: 64, nullable: true },
    preferredDate: { type: "string", length: 32, nullable: true },
    preferredTime: { type: "string", length: 32, nullable: true },
    pickupLocationId: { type: "string", length: 64, nullable: true },
    useCase: { type: "text" },
    notes: { type: "text", nullable: true },
    status: { type: "string", length: 32, defaultRaw: "'under_review'" },
    timeline: { type: "json" },
    assignedTo: { type: "string", length: 64, nullable: true },
    charges: { type: "json", nullable: true },
    decidedBy: { type: "string", length: 64, nullable: true },
    decidedAt: { type: "datetime", nullable: true },
    decisionReason: { type: "string", length: 1000, nullable: true },
    receiptSentAt: { type: "datetime", nullable: true },
    bookingPromptSentAt: { type: "datetime", nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
  indexes: [
    { properties: ["tenantId", "status"] },
    { properties: ["tenantId", "createdAt"] },
    { properties: ["vehicleId"] },
  ],
});
