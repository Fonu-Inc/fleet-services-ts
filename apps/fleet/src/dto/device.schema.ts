import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { DEVICE_SETUP_REQUEST_STATUSES, SETUP_REQUEST_CHARGE_KINDS } from "@shared/devices";
import { StandardApiResponse } from "@shared/openapi";
import { PaginationMetaSchema } from "@shared/pagination";
import { TRACKER_TYPES } from "../contexts/fleet/device-setup-requests/domain/entities/device-setup-request.entity";

export class VehicleGpsDeviceSchema {
  @ApiProperty()
  imei!: string;

  @ApiProperty()
  manufacturer!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty()
  firmwareVersion!: string;

  @ApiProperty()
  installedAt!: string;
}

export class GpsDeviceSchema {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  imei!: string;

  @ApiProperty()
  manufacturer!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty()
  firmwareVersion!: string;

  @ApiProperty({ nullable: true })
  installedAt!: string | null;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ enum: ["registered", "configured", "assigned", "active", "faulty", "decommissioned"] })
  status!: "registered" | "configured" | "assigned" | "active" | "faulty" | "decommissioned";

  @ApiProperty({ enum: ["registered", "config_pending", "configured", "verified_online", "assignable", "assigned", "faulty", "decommissioned"] })
  lifecycleStatus!: "registered" | "config_pending" | "configured" | "verified_online" | "assignable" | "assigned" | "faulty" | "decommissioned";

  @ApiProperty({ nullable: true })
  vehicleId!: string | null;

  @ApiProperty({ nullable: true })
  vehicleRegistrationNumber!: string | null;

  @ApiProperty({ nullable: true, enum: ["active", "inactive"] })
  vehicleStatus!: "active" | "inactive" | null;

  @ApiProperty({ nullable: true })
  signalStrength!: number | null;

  @ApiProperty({ nullable: true })
  batteryLevel!: number | null;

  @ApiProperty({ nullable: true })
  lastSeen!: string | null;

  @ApiProperty({ nullable: true })
  assignedAt!: string | null;
}

export class DeviceSchema {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  imei!: string;

  @ApiProperty()
  manufacturer!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty()
  firmwareVersion!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ enum: ["registered", "configured", "assigned", "active", "faulty", "decommissioned"] })
  status!: "registered" | "configured" | "assigned" | "active" | "faulty" | "decommissioned";

  @ApiProperty({ enum: ["registered", "config_pending", "configured", "verified_online", "assignable", "assigned", "faulty", "decommissioned"] })
  lifecycleStatus!: "registered" | "config_pending" | "configured" | "verified_online" | "assignable" | "assigned" | "faulty" | "decommissioned";

  @ApiProperty({ nullable: true })
  vehicleId!: string | null;

  @ApiProperty({ nullable: true })
  signalStrength!: number | null;

  @ApiProperty({ nullable: true })
  batteryLevel!: number | null;

  @ApiProperty({ nullable: true })
  lastSeen!: string | null;

  @ApiPropertyOptional({
    enum: ["online", "offline", "never_reported"],
    description: "Whether lastSeen is inside the tracking status timeout. Listed devices only.",
  })
  heartbeat?: "online" | "offline" | "never_reported";

  @ApiProperty({ nullable: true })
  assignedAt!: string | null;

  @ApiProperty({ nullable: true })
  traccarDeviceId!: string | null;

  @ApiProperty({ enum: ["pending", "registered", "failed"] })
  provisionStatus!: "pending" | "registered" | "failed";

  @ApiProperty({ description: "How many times registering the device with the tracking network has failed" })
  provisionAttempts!: number;

  @ApiProperty({ nullable: true, description: "When the next retry runs. Empty once retries are used up" })
  provisionNextAttemptAt!: string | null;

  @ApiProperty({ nullable: true, description: "Why the last registration attempt failed" })
  provisionError!: string | null;

  @ApiProperty({ nullable: true })
  suspendedAt!: string | null;

  @ApiProperty({ nullable: true })
  suspensionReason!: string | null;

  @ApiProperty({
    enum: ["platform", "tenant"],
    nullable: true,
    description: "Who suspended the device. A tenant can reinstate only its own suspensions; show Reinstate only when this is tenant.",
  })
  suspendedBy!: "platform" | "tenant" | null;

  @ApiProperty({ nullable: true, description: "Where the device returns on reinstatement (assigned comes back as assignable)." })
  preSuspensionLifecycleStatus!: string | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class DeviceResponse extends StandardApiResponse<DeviceSchema> {
  @ApiProperty({ type: DeviceSchema })
  data!: DeviceSchema;
}

export class DeviceListResponse extends StandardApiResponse<DeviceSchema[]> {
  @ApiProperty({ type: DeviceSchema, isArray: true })
  data!: DeviceSchema[];

  @ApiProperty({ type: PaginationMetaSchema })
  meta!: PaginationMetaSchema;
}

export class QuotaAllowanceSchema {
  @ApiProperty({ nullable: true, type: Number }) limit!: number | null;
  @ApiProperty() used!: number;
  @ApiProperty({ nullable: true, type: Number }) remaining!: number | null;
  @ApiProperty({ nullable: true, type: Number }) usedPercent!: number | null;
  @ApiProperty() unlimited!: boolean;
}

export class DeviceSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty({ description: "In service and reported within the heartbeat threshold (TRACKING_STATUS_TIMEOUT_SECONDS, default 600s)." })
  online!: number;
  @ApiProperty({ description: "In service and not online, including devices that have never reported." })
  offline!: number;
  @ApiProperty({ description: "Lifecycle verified_online, assignable or assigned. Not a heartbeat reading." })
  active!: number;
  @ApiProperty() registered!: number;
  @ApiProperty() assigned!: number;
  @ApiProperty() unassigned!: number;
  @ApiProperty() configured!: number;
  @ApiProperty({ description: "Lifecycle suspended." }) suspended!: number;
  @ApiProperty({ type: QuotaAllowanceSchema }) allowance!: QuotaAllowanceSchema;
}

export class DeviceSummaryResponse extends StandardApiResponse<DeviceSummarySchema> {
  @ApiProperty({ type: DeviceSummarySchema })
  data!: DeviceSummarySchema;
}

export class DeviceFilterOptionSchema {
  @ApiProperty() value!: string;
  @ApiProperty() label!: string;
}

export class DeviceFiltersSchema {
  @ApiProperty({ type: DeviceFilterOptionSchema, isArray: true })
  statuses!: DeviceFilterOptionSchema[];
  @ApiProperty({ type: String, isArray: true })
  manufacturers!: string[];
  @ApiProperty({ type: DeviceFilterOptionSchema, isArray: true })
  lastSeen!: DeviceFilterOptionSchema[];
}

export class DeviceFiltersResponse extends StandardApiResponse<DeviceFiltersSchema> {
  @ApiProperty({ type: DeviceFiltersSchema })
  data!: DeviceFiltersSchema;
}

export class DeviceSetupRequestTimelineEntrySchema {
  @ApiProperty({ enum: DEVICE_SETUP_REQUEST_STATUSES }) status!: string;
  @ApiProperty() at!: string;
  @ApiProperty({ nullable: true }) note!: string | null;
}

export class DeviceSetupRequestChargeLineSchema {
  @ApiProperty({ enum: SETUP_REQUEST_CHARGE_KINDS }) kind!: string;
  @ApiProperty() quantity!: number;
  @ApiProperty({ description: "Naira" }) unitPriceNgn!: number;
  @ApiProperty({ description: "Naira, quantity × unitPriceNgn" }) amountNgn!: number;
}

export class DeviceSetupRequestChargesSchema {
  @ApiProperty({ enum: ["NGN"] }) currency!: string;
  @ApiProperty({ example: "m2m_standard" }) planCode!: string;
  @ApiProperty() planName!: string;
  @ApiProperty({ type: DeviceSetupRequestChargeLineSchema, isArray: true }) lines!: DeviceSetupRequestChargeLineSchema[];
  @ApiProperty({ description: "Naira" }) totalNgn!: number;
}

export class DeviceSetupRequestSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ nullable: true }) requestedByUserId!: string | null;
  @ApiProperty({ nullable: true }) organisationName!: string | null;
  @ApiProperty({ nullable: true }) requestingEmail!: string | null;
  @ApiProperty({ example: "DVR-401882" }) referenceNumber!: string;
  @ApiProperty({ nullable: true }) manufacturer!: string | null;
  @ApiProperty({ nullable: true }) model!: string | null;
  @ApiProperty({ nullable: true, enum: TRACKER_TYPES }) trackerType!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty() simRequired!: boolean;
  @ApiProperty({ nullable: true }) carrierId!: string | null;
  @ApiProperty({ nullable: true }) planType!: string | null;
  @ApiProperty({ nullable: true }) bundleId!: string | null;
  @ApiProperty({ nullable: true }) vehicleId!: string | null;
  @ApiProperty({ nullable: true }) state!: string | null;
  @ApiProperty({ nullable: true }) city!: string | null;
  @ApiProperty({ nullable: true }) preferredDate!: string | null;
  @ApiProperty({ nullable: true }) preferredTime!: string | null;
  @ApiProperty({ nullable: true, description: "Pickup point from GET onboarding/applications/pickup-locations; null on requests made before pickup was required" }) pickupLocationId!: string | null;
  @ApiProperty() useCase!: string;
  @ApiProperty({ nullable: true }) notes!: string | null;
  @ApiProperty({ enum: DEVICE_SETUP_REQUEST_STATUSES }) status!: string;
  @ApiProperty({ type: DeviceSetupRequestTimelineEntrySchema, isArray: true })
  timeline!: DeviceSetupRequestTimelineEntrySchema[];
  @ApiProperty({ nullable: true, description: "Installer fitting the devices" }) assignedTo!: string | null;
  @ApiProperty({
    type: DeviceSetupRequestChargesSchema,
    nullable: true,
    description: "Plan price once when the tenant has no paid period, and installation per device, priced when the platform approves. Null before approval.",
  })
  charges!: DeviceSetupRequestChargesSchema | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class DeviceSetupRequestResponse extends StandardApiResponse<DeviceSetupRequestSchema> {
  @ApiProperty({ type: DeviceSetupRequestSchema })
  data!: DeviceSetupRequestSchema;
}

export class DeviceSetupRequestListResponse extends StandardApiResponse<DeviceSetupRequestSchema[]> {
  @ApiProperty({ type: DeviceSetupRequestSchema, isArray: true })
  data!: DeviceSetupRequestSchema[];

  @ApiProperty({ type: PaginationMetaSchema })
  meta!: PaginationMetaSchema;
}

export class DeviceAssignmentValidationSchema {
  @ApiProperty()
  canAssign!: boolean;

  @ApiProperty({ nullable: true })
  reason!: string | null;
}

export class DeviceAssignmentValidationResponse extends StandardApiResponse<DeviceAssignmentValidationSchema> {
  @ApiProperty({ type: DeviceAssignmentValidationSchema })
  data!: DeviceAssignmentValidationSchema;
}

export class BulkDeviceImportSchema {
  @ApiProperty()
  created!: number;

  @ApiProperty()
  updated!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty({ type: DeviceSchema, isArray: true })
  records!: DeviceSchema[];
}

export class BulkDeviceImportResponse extends StandardApiResponse<BulkDeviceImportSchema> {
  @ApiProperty({ type: BulkDeviceImportSchema })
  data!: BulkDeviceImportSchema;
}

export class GpsDeviceListResponse extends StandardApiResponse<GpsDeviceSchema[]> {
  @ApiProperty({ type: GpsDeviceSchema, isArray: true })
  data!: GpsDeviceSchema[];
}
