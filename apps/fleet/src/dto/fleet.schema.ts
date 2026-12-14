import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { DEVICE_SETUP_REQUEST_STATUSES, SETUP_REQUEST_CHARGE_KINDS } from "@shared/devices";
import { ErrorResponse, StandardApiResponse } from "@shared/openapi";
import { PaginationMetaSchema } from "@shared/pagination";
import { TRACKER_TYPES } from "../contexts/fleet/device-setup-requests/domain/entities/device-setup-request.entity";
import { VEHICLE_TABS, type VehicleTab } from "../contexts/fleet/vehicles/domain/vehicle-tabs";
import {
  DRIVER_SCORE_BANDS,
  DRIVER_TRIP_BANDS,
  type DriverScoreBand,
  type DriverTripBand,
} from "../contexts/fleet/drivers/domain/driver-roster";
import {
  BEHAVIOR_EVENT_TYPES,
  BEHAVIOR_SEVERITIES,
  type BehaviorEventType,
  type BehaviorSeverity,
} from "../contexts/fleet/drivers/domain/driver-behavior";
import { FATIGUE_RISK_LEVELS, type FatigueRiskLevel } from "../contexts/fleet/drivers/domain/driver-fatigue";
import { ALERT_SEVERITIES, ALERT_STATUSES } from "../contexts/fleet/alerts/domain/alert.entity";
import { DOCUMENT_ENTITY_TYPES, DOCUMENT_TYPES } from "../contexts/fleet/documents/domain/document.entity";
import { FUEL_BUDGET_PERIODS, type BudgetPeriodType } from "../contexts/fleet/fuel/domain/fuel-budget-period";
import { FLEET_ASSET_STATUSES } from "../contexts/fleet/shared/domain/fleet-status";
import { FLEET_FUEL_TYPES, FLEET_VEHICLE_TYPES } from "../contexts/fleet/vehicles/domain/entities/vehicle.entity";
import { MAINTENANCE_RECORD_PRIORITIES, MAINTENANCE_RECORD_STATUSES } from "../maintenance-record.repository";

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
    description: "Licence (plan year-1 price) and installation per device, priced when the platform approves. Null before approval.",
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

/** Vehicle record */
export class VehicleSchema {
  @ApiProperty()
  id!: string;
  @ApiProperty()
  registrationNumber!: string;
  @ApiProperty()
  plateNumber!: string;
  @ApiProperty({ nullable: true })
  vin!: string | null;
  @ApiProperty({ nullable: true })
  make!: string | null;
  @ApiProperty()
  model!: string;
  @ApiProperty({ nullable: true })
  year!: number | null;
  @ApiProperty({ enum: FLEET_VEHICLE_TYPES, nullable: true })
  type!: "truck" | "van" | "trailer" | null;
  @ApiPropertyOptional({ enum: FLEET_FUEL_TYPES, nullable: true })
  fuelType?: "diesel" | "petrol" | "ev" | "hybrid" | null;
  @ApiProperty({ nullable: true })
  capacity!: number | null;
  @ApiProperty()
  tenantId!: string;
  @ApiProperty({ enum: FLEET_ASSET_STATUSES })
  status!: "active" | "inactive" | "maintenance" | "decommissioned";
  @ApiProperty({ nullable: true })
  assignedDriverId!: string | null;
  @ApiPropertyOptional({ nullable: true })
  assignedDriverName?: string | null;
  @ApiPropertyOptional({ nullable: true })
  engineNumber?: string | null;
  @ApiPropertyOptional({ nullable: true })
  color?: string | null;
  @ApiPropertyOptional({ nullable: true, description: "Engine capacity in cc" })
  engineCapacityCc?: number | null;
  @ApiPropertyOptional({ enum: ["new", "used"], nullable: true })
  purchaseType?: "new" | "used" | null;
  @ApiPropertyOptional({ nullable: true, description: "Latest fuel level the tracker reported, 0-100" })
  fuelLevelPercent?: number | null;
  @ApiPropertyOptional({ nullable: true, description: "Latest odometer reading the tracker reported, in km" })
  odometerKm?: number | null;
  @ApiPropertyOptional({ description: "When the vehicle was added (ISO 8601)" })
  createdAt?: string;
  @ApiProperty({ type: VehicleGpsDeviceSchema, nullable: true })
  gpsDevice!: VehicleGpsDeviceSchema | null;
  @ApiPropertyOptional({ type: DeviceSchema, isArray: true, description: "Devices attached to this vehicle (Devices tab)" })
  devices?: DeviceSchema[];
  // Lazy () => ref: MaintenanceRecordSchema is declared later in this file,
  // so a direct value reference would hit the temporal dead zone when this
  // decorator evaluates at class-definition time.
  @ApiPropertyOptional({ type: () => MaintenanceRecordSchema, isArray: true, description: "Maintenance history for this vehicle (Maintenance tab)" })
  maintenanceRecords?: MaintenanceRecordSchema[];
  @ApiPropertyOptional({
    type: "array",
    items: {
      type: "object",
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        date: { type: "string" },
        distanceKm: { type: "number" },
        durationMinutes: { type: "number" },
        status: { type: "string" },
      },
    },
  })
  trips?: Array<{ from: string; to: string; date: string; distanceKm: number; durationMinutes: number; status: string }>;
}

export class VehicleResponse extends StandardApiResponse<VehicleSchema> {
  @ApiProperty({ type: VehicleSchema })
  data!: VehicleSchema;
}

export class VehicleListResponse extends StandardApiResponse<VehicleSchema[]> {
  @ApiProperty({ enum: VEHICLE_TABS, description: "The tab this response is for; unknown tabs fall back to vehicles" })
  tab!: VehicleTab;

  @ApiProperty({ type: VehicleSchema, isArray: true })
  data!: VehicleSchema[];

  @ApiPropertyOptional({ type: PaginationMetaSchema, description: "Present when page or limit was sent" })
  meta?: PaginationMetaSchema;
}

export class VehicleSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty() active!: number;
  @ApiProperty() inactive!: number;
  @ApiProperty() maintenance!: number;
  @ApiProperty() decommissioned!: number;
}

export class VehicleSummaryResponse extends StandardApiResponse<VehicleSummarySchema> {
  @ApiProperty({ type: VehicleSummarySchema })
  data!: VehicleSummarySchema;
}

export class GpsDeviceListResponse extends StandardApiResponse<GpsDeviceSchema[]> {
  @ApiProperty({ type: GpsDeviceSchema, isArray: true })
  data!: GpsDeviceSchema[];
}

export class DriverContactChannelsSchema {
  @ApiProperty({ nullable: true })
  whatsappNumber!: string | null;

  @ApiProperty({ nullable: true })
  smsNumber!: string | null;

  @ApiProperty({ nullable: true })
  voiceNumber!: string | null;
}

/** Driver record */
export class DriverSchema {
  /** UUID */
  id!: string;
  /** Driver first name */
  firstName!: string;
  /** Driver last name */
  lastName!: string;
  /** Full name */
  name!: string;
  /** Primary phone number */
  phone!: string;
  /** Optional email address */
  email!: string | null;
  /** Driver license number */
  licenseNumber!: string;
  /** License expiry date */
  licenseExpiryDate!: string | null;
  /** Tenant scope */
  tenantId!: string;
  /** Operational availability */
  status!: "active" | "available" | "offline" | "suspended";
  /** Preferred communication channel */
  communicationPreference!: "whatsapp" | "sms" | "email" | "voice";
  /** Assigned vehicle ID, if any */
  assignedVehicleId!: string | null;
  /** Contact channels used for dispatch communications */
  contactChannels!: DriverContactChannelsSchema;
  /** Stored delivery performance score, 0-100. Null until scored */
  performanceScore!: number | null;
  /** Deliveries the score was computed from */
  performanceJobsScored!: number | null;
  /** When the score was last computed */
  performanceScoredAt!: string | null;
  /** Record creation timestamp */
  createdAt!: string;
  /** Record update timestamp */
  updatedAt!: string;
}

/** Driver with the behaviour score the detail page shows */
export class ScoredDriverSchema extends DriverSchema {
  /** Telemetry behaviour score over the last 30 days, 0-100; same value as /drivers/{id}/detail. Null when no events. Not performanceScore, which is delivery punctuality */
  @ApiProperty({ type: Number, nullable: true })
  behaviorScore!: number | null;
  @ApiProperty({ enum: DRIVER_SCORE_BANDS })
  scoreBand!: DriverScoreBand;
}

export class ScoredDriverResponse extends StandardApiResponse<ScoredDriverSchema> {
  @ApiProperty({ type: ScoredDriverSchema })
  data!: ScoredDriverSchema;
}

/** Driver as listed on the roster, with the derived columns */
export class DriverListItemSchema extends ScoredDriverSchema {
  /** Dispatch jobs assigned to the driver, cancelled ones excluded */
  trips!: number;
  /** Assigned jobs that were delivered */
  completedTrips!: number;
  /** Band of completedTrips */
  @ApiProperty({ enum: DRIVER_TRIP_BANDS })
  tripBand!: DriverTripBand;
  /** True while one of the driver's jobs is under way (en-route, arrived or loaded) */
  onJob!: boolean;
  /** Days until the licence expires, negative once lapsed; null with no expiry on file. Same rule as /drivers/{id}/detail */
  @ApiProperty({ type: Number, nullable: true })
  licenseDaysUntilExpiry!: number | null;
  @ApiProperty({ enum: ["valid", "expiring", "expired", "unknown"] })
  licenseState!: "valid" | "expiring" | "expired" | "unknown";
  /** Same value as communicationPreference, defaulting to whatsapp */
  preferredChannel!: string;
}

export class DriverResponse extends StandardApiResponse<DriverSchema> {
  @ApiProperty({ type: DriverSchema })
  data!: DriverSchema;
}

export class DriverListResponse extends StandardApiResponse<DriverListItemSchema[]> {
  @ApiProperty({ type: DriverListItemSchema, isArray: true })
  data!: DriverListItemSchema[];

  @ApiProperty({ type: PaginationMetaSchema })
  meta!: PaginationMetaSchema;
}

export class BehaviorEventCountsSchema {
  hardBrake!: number;
  hardAccel!: number;
  sharpTurn!: number;
  speeding!: number;
  total!: number;
  critical!: number;
}

export class BehaviorScoresSchema {
  /** Weighted overall score, 0-100. Null when the driver has no events in the period */
  @ApiProperty({ type: Number, nullable: true })
  overall!: number | null;
  braking!: number;
  acceleration!: number;
  cornering!: number;
  speed!: number;
  counts!: BehaviorEventCountsSchema;
}

export class DriverBehaviorRankingItemSchema {
  driverId!: string;
  driverName!: string;
  /** 1-based position among scored drivers. Null for an unscored driver */
  @ApiProperty({ type: Number, nullable: true })
  rank!: number | null;
  eventsRecorded!: number;
  scores!: BehaviorScoresSchema;
  @ApiProperty({ enum: DRIVER_SCORE_BANDS })
  band!: DriverScoreBand;
}

export class DriverBehaviorRankingWeightsSchema {
  braking!: number;
  speeding!: number;
  acceleration!: number;
  cornering!: number;
}

export class DriverBehaviorRankingSchema {
  periodDays!: number;
  /** Percent weight of each dimension in the overall score */
  weights!: DriverBehaviorRankingWeightsSchema;
  /** Scored drivers by score descending, then unscored drivers by name */
  @ApiProperty({ type: DriverBehaviorRankingItemSchema, isArray: true })
  items!: DriverBehaviorRankingItemSchema[];
}

export class DriverBehaviorRankingResponse extends StandardApiResponse<DriverBehaviorRankingSchema> {
  @ApiProperty({ type: DriverBehaviorRankingSchema })
  data!: DriverBehaviorRankingSchema;

  @ApiProperty({ type: PaginationMetaSchema })
  meta!: PaginationMetaSchema;
}

export class DriverBehaviorSummarySchema {
  /** Average overall score of scored drivers, 0-100. Null when no driver has events in the period */
  @ApiProperty({ type: Number, nullable: true })
  averageScore!: number | null;
  eventsLast24h!: number;
  criticalLast24h!: number;
  driversScored!: number;
  driversTotal!: number;
  zoneEntries!: number;
  zoneExits!: number;
  /** Geofence alerts in the period the caller has not marked read */
  unreadGeofenceAlerts!: number;
  periodDays!: number;
}

export class DriverBehaviorSummaryResponse extends StandardApiResponse<DriverBehaviorSummarySchema> {
  @ApiProperty({ type: DriverBehaviorSummarySchema })
  data!: DriverBehaviorSummarySchema;
}

export class BehaviorEventSchema {
  id!: string;
  driverId!: string;
  @ApiProperty({ type: String, nullable: true })
  vehicleId!: string | null;
  @ApiProperty({ enum: BEHAVIOR_EVENT_TYPES })
  type!: BehaviorEventType;
  @ApiProperty({ enum: BEHAVIOR_SEVERITIES })
  severity!: BehaviorSeverity;
  @ApiProperty({ type: Number, nullable: true })
  speedKph!: number | null;
  @ApiProperty({ type: Number, nullable: true })
  latitude!: number | null;
  @ApiProperty({ type: Number, nullable: true })
  longitude!: number | null;
  occurredAt!: string;
}

export class BehaviorEventListSchema {
  total!: number;
  criticalCount!: number;
  /** Newest first */
  @ApiProperty({ type: BehaviorEventSchema, isArray: true })
  items!: BehaviorEventSchema[];
}

export class BehaviorEventListResponse extends StandardApiResponse<BehaviorEventListSchema> {
  @ApiProperty({ type: BehaviorEventListSchema })
  data!: BehaviorEventListSchema;
}

export class RecordedBehaviorEventSchema {
  id!: string;
  occurredAt!: string;
}

export class RecordedBehaviorEventResponse extends StandardApiResponse<RecordedBehaviorEventSchema> {
  @ApiProperty({ type: RecordedBehaviorEventSchema })
  data!: RecordedBehaviorEventSchema;
}

export class DeletedBehaviorEventSchema {
  id!: string;
  /** The driver whose behaviour score the event no longer counts toward */
  driverId!: string;
}

export class DeletedBehaviorEventResponse extends StandardApiResponse<DeletedBehaviorEventSchema> {
  @ApiProperty({ type: DeletedBehaviorEventSchema })
  data!: DeletedBehaviorEventSchema;
}

export class DriverBehaviorRecentEventSchema {
  id!: string;
  @ApiProperty({ enum: BEHAVIOR_EVENT_TYPES })
  type!: BehaviorEventType;
  @ApiProperty({ enum: BEHAVIOR_SEVERITIES })
  severity!: BehaviorSeverity;
  @ApiProperty({ type: Number, nullable: true })
  speedKph!: number | null;
  occurredAt!: string;
}

export class DriverBehaviorSchema {
  periodDays!: number;
  eventsRecorded!: number;
  @ApiProperty({ type: BehaviorScoresSchema })
  scores!: BehaviorScoresSchema;
  /** Up to 20, newest first */
  @ApiProperty({ type: DriverBehaviorRecentEventSchema, isArray: true })
  recentEvents!: DriverBehaviorRecentEventSchema[];
}

export class DriverBehaviorResponse extends StandardApiResponse<DriverBehaviorSchema> {
  @ApiProperty({ type: DriverBehaviorSchema })
  data!: DriverBehaviorSchema;
}

/** The alert's raw event payload. The geofence evaluator and dwell sweep set the zone fields; other keys may ride along */
export class GeofenceAlertDetailsSchema {
  @ApiPropertyOptional()
  zoneId?: string;
  @ApiPropertyOptional()
  zoneName?: string;
  @ApiPropertyOptional()
  zoneCategory?: string;
  @ApiPropertyOptional()
  lat?: number;
  @ApiPropertyOptional()
  lng?: number;
  @ApiPropertyOptional({ description: "When the vehicle crossed the boundary" })
  at?: string;
  @ApiPropertyOptional({ description: "Dwell alerts only" })
  minutesInside?: number;
}

export class GeofenceAlertFeedItemSchema {
  id!: string;
  @ApiProperty({ enum: ["geofence_entry", "geofence_exit", "geofence_dwell", "geofence_speeding"] })
  type!: string;
  @ApiProperty({ enum: ["entry", "exit", "dwell", "speeding"] })
  direction!: string;
  @ApiProperty({ enum: ALERT_SEVERITIES })
  severity!: string;
  @ApiProperty({ type: String, nullable: true })
  vehicleId!: string | null;
  @ApiProperty({ type: GeofenceAlertDetailsSchema })
  details!: GeofenceAlertDetailsSchema;
  triggeredAt!: string;
  /** Read by the caller; read state is per user */
  read!: boolean;
}

export class GeofenceAlertFeedSchema {
  total!: number;
  unread!: number;
  /** Newest first */
  @ApiProperty({ type: GeofenceAlertFeedItemSchema, isArray: true })
  items!: GeofenceAlertFeedItemSchema[];
}

export class GeofenceAlertFeedResponse extends StandardApiResponse<GeofenceAlertFeedSchema> {
  @ApiProperty({ type: GeofenceAlertFeedSchema })
  data!: GeofenceAlertFeedSchema;
}

export class GeofenceAlertsMarkedReadSchema {
  markedRead!: number;
  /** Ids the caller cannot see, left untouched */
  ignored!: number;
}

export class GeofenceAlertsMarkedReadResponse extends StandardApiResponse<GeofenceAlertsMarkedReadSchema> {
  @ApiProperty({ type: GeofenceAlertsMarkedReadSchema })
  data!: GeofenceAlertsMarkedReadSchema;
}

export class FatigueAnalysisSchema {
  id!: string;
  driverId!: string;
  @ApiProperty({ type: String, nullable: true })
  driverName!: string | null;
  /** Fatigue score, 0-10 */
  score!: number;
  @ApiProperty({ enum: FATIGUE_RISK_LEVELS })
  riskLevel!: FatigueRiskLevel;
  drivingMinutes!: number;
  /** 0-10 from observed breaks. Null when no break was recorded */
  @ApiProperty({ type: Number, nullable: true })
  restCompliance!: number | null;
  @ApiProperty({ type: String, isArray: true })
  indicators!: string[];
  @ApiProperty({ type: String, isArray: true })
  recommendations!: string[];
  analysis!: string;
  /** Partial until hours-of-service and driver-facing hardware exist */
  @ApiProperty({ enum: ["partial", "complete"] })
  dataQuality!: "partial" | "complete";
  analyzedAt!: string;
}

export class FatigueAnalysisResponse extends StandardApiResponse<FatigueAnalysisSchema> {
  @ApiProperty({ type: FatigueAnalysisSchema })
  data!: FatigueAnalysisSchema;
}

export class FatigueRiskCountsSchema {
  low!: number;
  medium!: number;
  high!: number;
  critical!: number;
}

export class FatigueSummarySchema {
  @ApiProperty({ type: Number, nullable: true })
  averageScore!: number | null;
  @ApiProperty({ type: Number, nullable: true })
  averageRestCompliance!: number | null;
  criticalAlerts!: number;
  highRiskAlerts!: number;
  totalAnalyses!: number;
  @ApiProperty({ type: FatigueRiskCountsSchema })
  byRisk!: FatigueRiskCountsSchema;
  driversAnalyzed!: number;
  driversTotal!: number;
  /** Latest analysis per driver, highest score first, up to 10 */
  @ApiProperty({ type: FatigueAnalysisSchema, isArray: true })
  recent!: FatigueAnalysisSchema[];
}

export class FatigueSummaryResponse extends StandardApiResponse<FatigueSummarySchema> {
  @ApiProperty({ type: FatigueSummarySchema })
  data!: FatigueSummarySchema;
}

export class FatigueHistoryEntrySchema {
  score!: number;
  @ApiProperty({ enum: FATIGUE_RISK_LEVELS })
  riskLevel!: FatigueRiskLevel;
  analyzedAt!: string;
}

export class DriverFatigueSchema {
  /** Latest analysis. Null until one has been run */
  @ApiProperty({ type: FatigueAnalysisSchema, nullable: true })
  current!: FatigueAnalysisSchema | null;
  /** Up to 10, newest first */
  @ApiProperty({ type: FatigueHistoryEntrySchema, isArray: true })
  history!: FatigueHistoryEntrySchema[];
}

export class DriverFatigueResponse extends StandardApiResponse<DriverFatigueSchema> {
  @ApiProperty({ type: DriverFatigueSchema })
  data!: DriverFatigueSchema;
}

/** 503 from every fatigue route while DRIVER_FATIGUE_ENABLED is unset */
export class FeatureDisabledErrorResponse extends ErrorResponse {
  @ApiProperty({ example: "Fatigue detection is not enabled for this deployment" })
  message!: string;
  @ApiProperty({ example: "Service Unavailable" })
  error!: string;
  @ApiProperty({ example: 503 })
  statusCode!: number;
  /** Tells a switched-off feature from a failure */
  @ApiProperty({ enum: ["driver_fatigue"] })
  feature!: "driver_fatigue";
}

export class VehicleDriverAssignmentSchema {
  @ApiProperty({ type: VehicleSchema })
  vehicle!: VehicleSchema;

  @ApiProperty({ type: DriverSchema })
  driver!: DriverSchema;
}

export class VehicleDriverAssignmentResponse extends StandardApiResponse<VehicleDriverAssignmentSchema> {
  @ApiProperty({ type: VehicleDriverAssignmentSchema })
  data!: VehicleDriverAssignmentSchema;
}

export class BulkImportSkippedSchema {
  @ApiProperty({ description: "1-based CSV line number" })
  line!: number;

  @ApiProperty()
  message!: string;
}

export class BulkVehicleImportSchema {
  @ApiProperty()
  created!: number;

  @ApiProperty()
  updated!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty({ type: VehicleSchema, isArray: true })
  records!: VehicleSchema[];
  @ApiProperty({ type: BulkImportSkippedSchema, isArray: true, description: "Rows that were not imported" })
  skipped!: BulkImportSkippedSchema[];
}

export class BulkVehicleImportResponse extends StandardApiResponse<BulkVehicleImportSchema> {
  @ApiProperty({ type: BulkVehicleImportSchema })
  data!: BulkVehicleImportSchema;
}

export class BulkDriverImportSchema {
  @ApiProperty()
  created!: number;

  @ApiProperty()
  updated!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty({ type: DriverSchema, isArray: true })
  records!: DriverSchema[];
  @ApiProperty({ type: BulkImportSkippedSchema, isArray: true, description: "Rows that were not imported" })
  skipped!: BulkImportSkippedSchema[];
}

export class BulkDriverImportResponse extends StandardApiResponse<BulkDriverImportSchema> {
  @ApiProperty({ type: BulkDriverImportSchema })
  data!: BulkDriverImportSchema;
}

export class DispatchSearchSchema {
  @ApiProperty({ type: VehicleSchema, isArray: true })
  vehicles!: VehicleSchema[];

  @ApiProperty({ type: DriverSchema, isArray: true })
  drivers!: DriverSchema[];
}

export class DispatchSearchResponse extends StandardApiResponse<DispatchSearchSchema> {
  @ApiProperty({ type: DispatchSearchSchema })
  data!: DispatchSearchSchema;
}

export class RecommendedVehicleSchema {
  @ApiProperty() id!: string;
  @ApiProperty() plateNumber!: string;
  @ApiProperty({ nullable: true }) type!: string | null;
  @ApiProperty({ nullable: true }) capacity!: number | null;
  @ApiProperty() status!: string;
}

export class RecommendedDriverSchema {
  @ApiProperty() driverId!: string;
  @ApiProperty() driverName!: string;
  @ApiProperty({ nullable: true }) phone!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) assignedVehicleId!: string | null;
  @ApiProperty({ type: RecommendedVehicleSchema, nullable: true }) vehicle!: RecommendedVehicleSchema | null;
  @ApiProperty({ type: Number, nullable: true, description: "Behaviour score over the last 30 days, same as the roster; null when unscored" }) behaviorScore!: number | null;
  @ApiProperty({ description: "Assigned jobs that were delivered, same as the roster" }) completedTrips!: number;
  @ApiProperty({ nullable: true }) licenseExpiryDate!: string | null;
  @ApiProperty({ description: "False when the driver cannot take a job now: licence expired, on an active job or offline" }) available!: boolean;
  @ApiProperty({ nullable: true }) unavailableReason!: string | null;
  @ApiProperty() score!: number;
  @ApiProperty({ nullable: true }) distanceKm!: number | null;
  @ApiProperty({ type: String, isArray: true }) reasons!: string[];
}

export class RecommendDriversResponse extends StandardApiResponse<RecommendedDriverSchema[]> {
  @ApiProperty({ type: RecommendedDriverSchema, isArray: true })
  data!: RecommendedDriverSchema[];
}

export class RecommendedVehicleRankSchema {
  @ApiProperty() vehicleId!: string;
  @ApiProperty() plateNumber!: string;
  @ApiProperty({ nullable: true }) make!: string | null;
  @ApiProperty() model!: string;
  @ApiProperty({ nullable: true }) year!: number | null;
  @ApiProperty({ nullable: true }) type!: string | null;
  @ApiProperty({ nullable: true }) fuelType!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) capacityWeightKg!: number | null;
  @ApiProperty({ nullable: true }) capacityVolumeM3!: number | null;
  @ApiProperty({ description: "False when the vehicle cannot take a job now: on an active job, in the workshop or not active" }) available!: boolean;
  @ApiProperty({ nullable: true }) unavailableReason!: string | null;
  @ApiProperty({ description: "0-100, higher is a better fit" }) score!: number;
  @ApiProperty({ nullable: true }) distanceKm!: number | null;
  @ApiProperty({ type: String, isArray: true }) reasons!: string[];
}

export class RecommendVehiclesResponse extends StandardApiResponse<RecommendedVehicleRankSchema[]> {
  @ApiProperty({ type: RecommendedVehicleRankSchema, isArray: true })
  data!: RecommendedVehicleRankSchema[];
}

export class FleetHealthResponse extends StandardApiResponse<{ service: string }> {
  @ApiProperty({ type: "object", properties: { service: { type: "string" } } })
  data!: { service: string };
}

export class VehicleHealthSchema {
  @ApiProperty()
  vehicleId!: string;

  @ApiProperty()
  plateNumber!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty({ nullable: true })
  assignedDriverId!: string | null;

  @ApiProperty({ nullable: true })
  deviceId!: string | null;

  @ApiProperty({ nullable: true })
  lastSeen!: number | null;

  @ApiProperty()
  healthy!: boolean;
}

export class VehicleHealthListResponse extends StandardApiResponse<VehicleHealthSchema[]> {
  @ApiProperty({ type: VehicleHealthSchema, isArray: true })
  data!: VehicleHealthSchema[];
}

export class VehicleHealthResponse extends StandardApiResponse<VehicleHealthSchema> {
  @ApiProperty({ type: VehicleHealthSchema })
  data!: VehicleHealthSchema;
}

export class NearestVehicleSchema {
  @ApiProperty()
  vehicleId!: string;

  @ApiProperty()
  plateNumber!: string;

  @ApiProperty()
  model!: string;

  @ApiProperty({ nullable: true })
  assignedDriverId!: string | null;

  @ApiProperty()
  lat!: number;

  @ApiProperty()
  lng!: number;

  @ApiProperty()
  distanceKm!: number;
}

export class NearestVehicleListResponse extends StandardApiResponse<NearestVehicleSchema[]> {
  @ApiProperty({ type: NearestVehicleSchema, isArray: true })
  data!: NearestVehicleSchema[];
}

export class AlertSchema {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  type!: string;

  @ApiProperty({ enum: ALERT_SEVERITIES })
  severity!: string;

  @ApiProperty({ enum: ALERT_STATUSES })
  status!: string;

  @ApiProperty({ nullable: true })
  vehicleId!: string | null;

  @ApiProperty({ nullable: true })
  jobId!: string | null;

  @ApiProperty({ type: "object", additionalProperties: true })
  details!: Record<string, unknown>;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  triggeredAt!: string;

  @ApiProperty({ nullable: true })
  acknowledgedAt!: string | null;

  @ApiProperty({ nullable: true })
  resolvedAt!: string | null;

  @ApiProperty({ nullable: true })
  escalatedAt!: string | null;

  @ApiProperty({ nullable: true })
  acknowledgedBy!: string | null;

  @ApiProperty({ nullable: true })
  resolvedBy!: string | null;
}

export class AlertListResponse extends StandardApiResponse<AlertSchema[]> {
  @ApiProperty({ type: AlertSchema, isArray: true })
  data!: AlertSchema[];
}

export class AlertResponse extends StandardApiResponse<AlertSchema> {
  @ApiProperty({ type: AlertSchema })
  data!: AlertSchema;
}

export class AlertStatsSchema {
  @ApiProperty()
  total!: number;

  @ApiProperty({ type: "object", additionalProperties: true })
  byStatus!: Record<string, number>;

  @ApiProperty({ type: "object", additionalProperties: true })
  byType!: Record<string, number>;

  @ApiProperty({ type: "object", additionalProperties: true })
  bySeverity!: Record<string, number>;

  @ApiProperty({ nullable: true })
  meanTimeToResolveMs!: number | null;
}

export class AlertStatsResponse extends StandardApiResponse<AlertStatsSchema> {
  @ApiProperty({ type: AlertStatsSchema })
  data!: AlertStatsSchema;
}

export class DashboardVehiclesSchema {
  @ApiProperty() total!: number;
  @ApiProperty() active!: number;
  @ApiProperty() inactive!: number;
  @ApiProperty() assigned!: number;
  @ApiProperty() seenInLastHour!: number;
}

export class DashboardDriversSchema {
  @ApiProperty() total!: number;
  @ApiProperty() active!: number;
  @ApiProperty() inactive!: number;
  @ApiProperty() assigned!: number;
}

export class DashboardJobsSchema {
  @ApiProperty() total!: number;
  @ApiProperty({ type: "object", additionalProperties: true }) byStatus!: Record<string, number>;
}

export class DashboardAlertsSchema {
  @ApiProperty() open!: number;
  @ApiProperty() escalated!: number;
}

export class DashboardSchema {
  @ApiProperty({ type: DashboardVehiclesSchema }) vehicles!: DashboardVehiclesSchema;
  @ApiProperty({ type: DashboardDriversSchema }) drivers!: DashboardDriversSchema;
  @ApiProperty({ type: DashboardJobsSchema }) jobs!: DashboardJobsSchema;
  @ApiProperty({ type: DashboardAlertsSchema }) alerts!: DashboardAlertsSchema;
  @ApiProperty() generatedAt!: string;
}

export class DashboardResponse extends StandardApiResponse<DashboardSchema> {
  @ApiProperty({ type: DashboardSchema })
  data!: DashboardSchema;
}

export class DeliveryMetricsSchema {
  @ApiProperty() totalJobs!: number;
  @ApiProperty() delivered!: number;
  @ApiProperty() cancelled!: number;
  @ApiProperty() inProgress!: number;
  @ApiProperty() deliverySuccessRate!: number;
  @ApiProperty({ nullable: true }) averageCycleTimeMs!: number | null;
  @ApiProperty() vehicleUtilizationRate!: number;
  @ApiProperty() generatedAt!: string;
}

export class DeliveryMetricsResponse extends StandardApiResponse<DeliveryMetricsSchema> {
  @ApiProperty({ type: DeliveryMetricsSchema })
  data!: DeliveryMetricsSchema;
}

export class DocumentSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ enum: DOCUMENT_ENTITY_TYPES }) entityType!: string;
  @ApiProperty() entityId!: string;
  @ApiProperty({ enum: DOCUMENT_TYPES }) docType!: string;
  @ApiProperty() filename!: string;
  @ApiProperty() contentType!: string;
  @ApiProperty() sizeBytes!: number;
  @ApiProperty() uploadedBy!: string;
  @ApiProperty() uploadedAt!: string;
  @ApiProperty({ nullable: true }) expiresAt!: string | null;
}

export class DocumentResponse extends StandardApiResponse<DocumentSchema> {
  @ApiProperty({ type: DocumentSchema })
  data!: DocumentSchema;
}

export class DocumentListResponse extends StandardApiResponse<DocumentSchema[]> {
  @ApiProperty({ type: DocumentSchema, isArray: true })
  data!: DocumentSchema[];
}

export class DownloadUrlSchema {
  @ApiProperty() url!: string;
  @ApiProperty() expiresIn!: number;
}

export class DownloadUrlResponse extends StandardApiResponse<DownloadUrlSchema> {
  @ApiProperty({ type: DownloadUrlSchema })
  data!: DownloadUrlSchema;
}

export class AccessLogEntrySchema {
  @ApiProperty() id!: string;
  @ApiProperty() docId!: string;
  @ApiProperty({ enum: ["upload", "download"] }) action!: string;
  @ApiProperty() userId!: string;
  @ApiProperty() ip!: string;
  @ApiProperty() at!: string;
}

export class AccessLogListResponse extends StandardApiResponse<AccessLogEntrySchema[]> {
  @ApiProperty({ type: AccessLogEntrySchema, isArray: true })
  data!: AccessLogEntrySchema[];
}

export class UploadedMediaSchema {
  @ApiProperty()
  key!: string;

  @ApiProperty()
  url!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty()
  contentType!: string;

  @ApiProperty()
  size!: number;
}

export class UploadedMediaResponse extends StandardApiResponse<UploadedMediaSchema> {
  @ApiProperty({ type: UploadedMediaSchema })
  data!: UploadedMediaSchema;
}

export class FuelRecordSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() vehicleId!: string;
  @ApiPropertyOptional({ nullable: true, description: "Vehicle registration/plate number, joined from the vehicle record" })
  vehiclePlateNumber?: string | null;
  @ApiProperty({ nullable: true }) driverId!: string | null;
  @ApiPropertyOptional({ nullable: true, description: "Driver name, joined from the driver record" })
  driverName?: string | null;
  @ApiProperty({ nullable: true }) vehicleType!: string | null;
  @ApiProperty() liters!: number;
  @ApiProperty() pricePerLiter!: number;
  @ApiProperty() totalCost!: number;
  @ApiProperty({ nullable: true }) station!: string | null;
  @ApiProperty({ nullable: true }) odometer!: number | null;
  @ApiProperty() recordedAt!: string;
  @ApiProperty() recordedBy!: string;
  @ApiProperty({ nullable: true }) deletedAt!: string | null;
}

export class FuelRecordResponse extends StandardApiResponse<FuelRecordSchema> {
  @ApiProperty({ type: FuelRecordSchema })
  data!: FuelRecordSchema;
}

export class FuelRecordListResponse extends StandardApiResponse<FuelRecordSchema[]> {
  @ApiProperty({ type: FuelRecordSchema, isArray: true })
  data!: FuelRecordSchema[];
}

export class FuelTypeBreakdownSchema {
  @ApiProperty() liters!: number;
  @ApiProperty() totalCost!: number;
  @ApiProperty() records!: number;
}

export class ConsumptionBucketSchema {
  @ApiProperty() label!: string;
  @ApiProperty() liters!: number;
  @ApiProperty() totalCost!: number;
  @ApiProperty() records!: number;
  @ApiProperty({ type: "object", additionalProperties: true })
  byFuelType!: Record<string, FuelTypeBreakdownSchema>;
}

export class FuelConsumptionResponse extends StandardApiResponse<ConsumptionBucketSchema[]> {
  @ApiProperty({ type: ConsumptionBucketSchema, isArray: true })
  data!: ConsumptionBucketSchema[];
}

export class FuelBudgetSchema {
  @ApiProperty() id!: string;
  @ApiProperty() vehicleId!: string;
  @ApiProperty({ enum: ["vehicle", "fleet"] }) scope!: "vehicle" | "fleet";
  @ApiProperty({ enum: FUEL_BUDGET_PERIODS }) periodType!: BudgetPeriodType;
  @ApiProperty() amountNgn!: number;
}

export class FuelBudgetListResponse extends StandardApiResponse<FuelBudgetSchema[]> {
  @ApiProperty({ type: FuelBudgetSchema, isArray: true })
  data!: FuelBudgetSchema[];
}

export class FuelBudgetResponse extends StandardApiResponse<FuelBudgetSchema> {
  @ApiProperty({ type: FuelBudgetSchema })
  data!: FuelBudgetSchema;
}

export class FuelBudgetVsActualRowSchema {
  @ApiProperty() vehicleId!: string;
  @ApiProperty({ enum: FUEL_BUDGET_PERIODS }) periodType!: BudgetPeriodType;
  @ApiProperty() budgetedNgn!: number;
  @ApiProperty() actualNgn!: number;
  @ApiProperty() variance!: number;
  @ApiProperty({ nullable: true }) utilizationPct!: number | null;
}

export class FuelBudgetVsActualSchema {
  @ApiProperty() windowStart!: string;
  @ApiProperty() windowEnd!: string;
  @ApiProperty() windowDays!: number;
  @ApiProperty({ type: FuelBudgetVsActualRowSchema, isArray: true })
  vehicles!: FuelBudgetVsActualRowSchema[];
  @ApiProperty({ type: FuelBudgetVsActualRowSchema, nullable: true })
  fleet!: FuelBudgetVsActualRowSchema | null;
}

export class FuelBudgetVsActualResponse extends StandardApiResponse<FuelBudgetVsActualSchema> {
  @ApiProperty({ type: FuelBudgetVsActualSchema })
  data!: FuelBudgetVsActualSchema;
}

export class VehicleEfficiencySchema {
  @ApiProperty() vehicleId!: string;
  @ApiProperty({ nullable: true }) kmPerLiter!: number | null;
  @ApiProperty() belowThreshold!: boolean;
  @ApiProperty({ nullable: true }) threshold!: number | null;
}

export class FuelEfficiencyResponse extends StandardApiResponse<VehicleEfficiencySchema[]> {
  @ApiProperty({ type: VehicleEfficiencySchema, isArray: true })
  data!: VehicleEfficiencySchema[];
}

export class FuelThresholdSchema {
  @ApiProperty() vehicleType!: string;
  @ApiProperty() minKmPerLiter!: number;
}

export class FuelThresholdResponse extends StandardApiResponse<FuelThresholdSchema> {
  @ApiProperty({ type: FuelThresholdSchema })
  data!: FuelThresholdSchema;
}

export class FuelThresholdListResponse extends StandardApiResponse<FuelThresholdSchema[]> {
  @ApiProperty({ type: FuelThresholdSchema, isArray: true })
  data!: FuelThresholdSchema[];
}

export class VehicleSafetyRadarSchema {
  @ApiProperty({ type: Number, nullable: true, description: "Average braking score (0-100); null when no driver event was scored in the period" })
  braking!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Average acceleration score (0-100); null when no driver event was scored in the period" })
  acceleration!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Average speed-control score (0-100); null when no driver event was scored in the period" })
  speedControl!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: "Average cornering score (0-100); null when no driver event was scored in the period" })
  cornering!: number | null;

  @ApiProperty()
  periodDays!: number;
}

export class VehicleSafetyRadarResponse extends StandardApiResponse<VehicleSafetyRadarSchema> {
  @ApiProperty({ type: VehicleSafetyRadarSchema })
  data!: VehicleSafetyRadarSchema;
}

/* ── Webhooks ──────────────────────────────────────────────────────────── */

export class ErpWebhookDataSchema {
  @ApiProperty()
  ok!: boolean;

  @ApiProperty({ description: "Internal job id created or updated" })
  jobId!: string;
}

export class ErpWebhookResponse extends StandardApiResponse<ErpWebhookDataSchema> {
  @ApiProperty({ type: ErpWebhookDataSchema })
  data!: ErpWebhookDataSchema;
}

export class IntegrationHealthSchema {
  @ApiProperty({ description: "Integration source key (cpaas, erp, gps_webhook, …)" })
  source!: string;

  @ApiProperty({ nullable: true, description: "ISO timestamp of last received event" })
  lastReceived!: string | null;

  @ApiProperty()
  successCount!: number;

  @ApiProperty()
  failureCount!: number;

  @ApiProperty({ description: "True if an event was received in the last hour" })
  healthy!: boolean;
}

export class IntegrationHealthResponse extends StandardApiResponse<IntegrationHealthSchema[]> {
  @ApiProperty({ type: IntegrationHealthSchema, isArray: true })
  data!: IntegrationHealthSchema[];
}

/* ── Shared message-only response ─────────────────────────────────────── */

export class MessageResponse extends StandardApiResponse<null> {
  @ApiProperty({ nullable: true, type: "object", additionalProperties: true })
  data!: null;
}

/* ── Analytics ────────────────────────────────────────────────────────── */

export class AnalyticsVehiclesSchema {
  @ApiProperty() total!: number;
  @ApiProperty() active!: number;
  @ApiProperty() inactive!: number;
  @ApiProperty() maintenance!: number;
  @ApiProperty() decommissioned!: number;
}

export class AnalyticsDriversSchema {
  @ApiProperty() total!: number;
  @ApiProperty() active!: number;
  @ApiProperty() inactive!: number;
}

export class AnalyticsJobsSchema {
  @ApiProperty() total!: number;
  @ApiProperty() completed!: number;
  @ApiProperty() inProgress!: number;
  @ApiProperty() pending!: number;
}

export class AnalyticsSafetySchema {
  @ApiProperty() totalEvents!: number;
  @ApiProperty() open!: number;
  @ApiProperty() critical!: number;
}

export class AnalyticsSummarySchema {
  @ApiProperty({ type: AnalyticsVehiclesSchema }) vehicles!: AnalyticsVehiclesSchema;
  @ApiProperty({ type: AnalyticsDriversSchema }) drivers!: AnalyticsDriversSchema;
  @ApiProperty({ type: AnalyticsJobsSchema }) jobs!: AnalyticsJobsSchema;
  @ApiProperty({ type: AnalyticsSafetySchema }) safety!: AnalyticsSafetySchema;
  @ApiProperty({ nullable: true, type: Number, description: "Average of scored drivers (0-100); null when no driver was scored in the period" })
  safetyScore!: number | null;
  @ApiProperty({ description: "Amounts of delivered jobs in the period (NGN), as profit and loss counts revenue" }) revenue!: number;
  @ApiProperty() periodDays!: number;
}

export class AnalyticsSummaryResponse extends StandardApiResponse<AnalyticsSummarySchema> {
  @ApiProperty({ type: AnalyticsSummarySchema })
  data!: AnalyticsSummarySchema;
}

export class FleetStatusBreakdownSchema {
  @ApiProperty() id!: string;
  @ApiProperty() plateNumber!: string;
  @ApiProperty() status!: string;
  @ApiProperty() type!: string;
  @ApiProperty({ nullable: true }) assignedDriverId!: string | null;
}

export class FleetStatusSchema {
  @ApiProperty() total!: number;
  @ApiProperty({ type: "object", additionalProperties: true }) byStatus!: Record<string, number>;
  @ApiProperty({ type: FleetStatusBreakdownSchema, isArray: true }) breakdown!: FleetStatusBreakdownSchema[];
  @ApiProperty() periodDays!: number;
}

export class FleetStatusResponse extends StandardApiResponse<FleetStatusSchema> {
  @ApiProperty({ type: FleetStatusSchema })
  data!: FleetStatusSchema;
}

export class JobPipelineSchema {
  @ApiProperty() total!: number;
  @ApiProperty({ type: "object", additionalProperties: true }) byStatus!: Record<string, number>;
  @ApiProperty() periodDays!: number;
}

export class JobPipelineResponse extends StandardApiResponse<JobPipelineSchema> {
  @ApiProperty({ type: JobPipelineSchema })
  data!: JobPipelineSchema;
}

export class FuelLevelVehicleSchema {
  @ApiProperty() vehicleId!: string;
  @ApiProperty() plateNumber!: string;
  @ApiProperty({ nullable: true }) fuelLevelPercent!: number | null;
  @ApiProperty({ nullable: true }) lastUpdated!: string | null;
}

export class FuelLevelsSchema {
  @ApiProperty() periodDays!: number;
  @ApiProperty({ type: FuelLevelVehicleSchema, isArray: true }) vehicles!: FuelLevelVehicleSchema[];
}

export class FuelLevelsResponse extends StandardApiResponse<FuelLevelsSchema> {
  @ApiProperty({ type: FuelLevelsSchema })
  data!: FuelLevelsSchema;
}

export class DriverScoreSchema {
  @ApiProperty() driverId!: string;
  @ApiProperty() driverName!: string;
  @ApiProperty() incidents!: number;
  @ApiProperty() harshBraking!: number;
  @ApiProperty() overspeeding!: number;
  @ApiProperty({ nullable: true, type: Number, description: "Null when no event was recorded against the driver in the period" })
  safetyScore!: number | null;
}

export class DriverScoreListResponse extends StandardApiResponse<DriverScoreSchema[]> {
  @ApiProperty({ type: DriverScoreSchema, isArray: true })
  data!: DriverScoreSchema[];
}

export class AnalyticsEventSchema {
  @ApiProperty() id!: string;
  @ApiProperty() type!: string;
  @ApiProperty() severity!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) vehicleId!: string | null;
  @ApiProperty({ nullable: true, type: String, description: "Driver currently assigned to the vehicle" }) driverName!: string | null;
  @ApiProperty({ nullable: true }) jobId!: string | null;
  @ApiProperty({ type: "object", additionalProperties: true }) details!: Record<string, unknown>;
  @ApiProperty() triggeredAt!: string;
}

export class AnalyticsEventListResponse extends StandardApiResponse<AnalyticsEventSchema[]> {
  @ApiProperty({ type: AnalyticsEventSchema, isArray: true })
  data!: AnalyticsEventSchema[];
}

/* ── Maintenance profiles ─────────────────────────────────────────────── */

export class MaintenanceProfileSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() vehicleId!: string;
  @ApiPropertyOptional({ nullable: true }) vehicleRegistrationNumber?: string | null;
  @ApiPropertyOptional({ nullable: true }) vehiclePlateNumber?: string | null;
  @ApiProperty() serviceType!: string;
  @ApiProperty() serviceLabel!: string;
  @ApiProperty({ enum: ["date", "mileage", "both", "months"] })
  intervalType!: "date" | "mileage" | "both" | "months";
  @ApiProperty({ nullable: true }) intervalDays!: number | null;
  @ApiProperty({ nullable: true }) intervalMonths!: number | null;
  @ApiProperty({ nullable: true }) intervalKm!: number | null;
  @ApiProperty({ nullable: true }) lastServiceDate!: string | null;
  @ApiProperty({ nullable: true }) lastServiceMileage!: number | null;
  @ApiProperty({ nullable: true }) currentMileage!: number | null;
  @ApiProperty({ enum: ["telemetry", "manual"] })
  mileageSource!: "telemetry" | "manual";
  @ApiProperty({ nullable: true }) nextDueDate!: string | null;
  @ApiProperty({ nullable: true }) nextDueMileage!: number | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
  @ApiProperty({ enum: ["overdue", "due", "upcoming", "completed"] })
  lifecycleStatus!: "overdue" | "due" | "upcoming" | "completed";
}

export class MaintenanceProfileResponse extends StandardApiResponse<MaintenanceProfileSchema> {
  @ApiProperty({ type: MaintenanceProfileSchema })
  data!: MaintenanceProfileSchema;
}

export class MaintenanceProfileListResponse extends StandardApiResponse<MaintenanceProfileSchema[]> {
  @ApiProperty({ type: MaintenanceProfileSchema, isArray: true })
  data!: MaintenanceProfileSchema[];
}

export class MaintenanceProfilesSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty() overdue!: number;
  @ApiProperty() due!: number;
  @ApiProperty() upcoming!: number;
  @ApiProperty({ description: "Serviced in the last 30 days; also counted in their lifecycle status" }) completed!: number;
}

export class MaintenanceProfilesSummaryResponse extends StandardApiResponse<MaintenanceProfilesSummarySchema> {
  @ApiProperty({ type: MaintenanceProfilesSummarySchema })
  data!: MaintenanceProfilesSummarySchema;
}

/* ── Maintenance records ──────────────────────────────────────────────── */

export class MaintenanceRecordSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() vehicleId!: string;
  @ApiPropertyOptional({ nullable: true, description: "Vehicle registration number, joined from the vehicle record" })
  vehicleRegistrationNumber?: string | null;
  @ApiProperty() maintenanceType!: string;
  @ApiProperty({ nullable: true }) serviceCategory!: string | null;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ enum: MAINTENANCE_RECORD_STATUSES })
  status!: "scheduled" | "in_progress" | "completed" | "cancelled";
  @ApiProperty({ enum: MAINTENANCE_RECORD_PRIORITIES })
  priority!: "low" | "medium" | "high" | "critical";
  @ApiProperty({ nullable: true }) scheduledDate!: string | null;
  @ApiProperty({ nullable: true }) completedDate!: string | null;
  @ApiProperty({ nullable: true }) cost!: number | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) technician!: string | null;
  @ApiProperty({ nullable: true, description: "Workshop or garage doing the work" }) workshop!: string | null;
  @ApiProperty({ nullable: true }) notes!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class MaintenanceRecordResponse extends StandardApiResponse<MaintenanceRecordSchema> {
  @ApiProperty({ type: MaintenanceRecordSchema })
  data!: MaintenanceRecordSchema;
}

export class MaintenanceRecordListResponse extends StandardApiResponse<MaintenanceRecordSchema[]> {
  @ApiProperty({ type: MaintenanceRecordSchema, isArray: true })
  data!: MaintenanceRecordSchema[];
}

export class MaintenanceRecordsSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty() scheduled!: number;
  @ApiProperty() inProgress!: number;
  @ApiProperty() completed!: number;
  @ApiProperty() overdue!: number;
  @ApiProperty() totalCostNgn!: number;
}

export class MaintenanceRecordsSummaryResponse extends StandardApiResponse<MaintenanceRecordsSummarySchema> {
  @ApiProperty({ type: MaintenanceRecordsSummarySchema })
  data!: MaintenanceRecordsSummarySchema;
}

export class ReminderQueuedSchema {
  @ApiProperty() queued!: number;
  @ApiProperty() message!: string;
  @ApiPropertyOptional({ description: "Who the reminder was sent to." }) recipient?: string;
}

export class ReminderQueuedResponse extends StandardApiResponse<ReminderQueuedSchema> {
  @ApiProperty({ type: ReminderQueuedSchema })
  data!: ReminderQueuedSchema;
}

/* ── Geofence zones ───────────────────────────────────────────────────── */

class GeofenceCenterSchema {
  @ApiProperty() latitude!: number;
  @ApiProperty() longitude!: number;
}

class GeofenceSpeedLimitSchema {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ nullable: true }) limitKph!: number | null;
}

class GeofenceAlertsSchema {
  @ApiProperty() entry!: boolean;
  @ApiProperty() exit!: boolean;
  @ApiProperty() dwell!: boolean;
  @ApiProperty({ nullable: true }) dwellMinutes!: number | null;
  @ApiProperty({ type: GeofenceSpeedLimitSchema }) speedLimit!: GeofenceSpeedLimitSchema;
}

class GeofenceScheduleSchema {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ nullable: true }) timezone!: string | null;
  @ApiProperty({ type: String, isArray: true }) days!: string[];
  @ApiProperty({ nullable: true }) startTime!: string | null;
  @ApiProperty({ nullable: true }) endTime!: string | null;
}

export class GeofenceZoneSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty() zoneType!: string;
  @ApiProperty({ enum: ["CIRCLE", "POLYGON"] }) shape!: "CIRCLE" | "POLYGON";
  @ApiProperty({ type: GeofenceCenterSchema, nullable: true }) center!: GeofenceCenterSchema | null;
  @ApiProperty({ type: "array", items: { type: "array", items: { type: "number" } } })
  coordinates!: number[][];
  @ApiProperty({ nullable: true }) radiusMeters!: number | null;
  @ApiProperty({ enum: ["ACTIVE", "ARCHIVED"] })
  status!: "ACTIVE" | "ARCHIVED";
  @ApiProperty() category!: string;
  @ApiProperty({ type: GeofenceAlertsSchema }) alerts!: GeofenceAlertsSchema;
  @ApiProperty({ type: GeofenceScheduleSchema }) schedule!: GeofenceScheduleSchema;
  @ApiProperty({ type: String, isArray: true }) assignedVehicleIds!: string[];
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

export class GeofenceZoneResponse extends StandardApiResponse<GeofenceZoneSchema> {
  @ApiProperty({ type: GeofenceZoneSchema })
  data!: GeofenceZoneSchema;
}

export class GeofenceZoneListResponse extends StandardApiResponse<GeofenceZoneSchema[]> {
  @ApiProperty({ type: GeofenceZoneSchema, isArray: true })
  data!: GeofenceZoneSchema[];
}

/* ── Compliance documents ─────────────────────────────────────────────── */

export class ComplianceDocumentSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ nullable: true }) vehicleId!: string | null;
  @ApiProperty() documentType!: string;
  @ApiProperty() documentName!: string;
  @ApiProperty({ nullable: true, description: "Licence or certificate number" }) documentNumber!: string | null;
  @ApiProperty({ nullable: true, description: "Registration of the vehicle the document belongs to" })
  vehicleRegistrationNumber!: string | null;
  @ApiProperty({ nullable: true }) vehiclePlateNumber!: string | null;
  @ApiProperty({ nullable: true }) issueDate!: string | null;
  @ApiProperty({ nullable: true }) expiryDate!: string | null;
  @ApiProperty() reminderDays!: number;
  @ApiProperty({ nullable: true }) fileUrl!: string | null;
  @ApiProperty({ nullable: true }) fileSize!: number | null;
  @ApiProperty({ nullable: true }) notes!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
  @ApiProperty({ enum: ["valid", "expiring", "expired"] })
  status!: "valid" | "expiring" | "expired";
}

export class ComplianceDocumentResponse extends StandardApiResponse<ComplianceDocumentSchema> {
  @ApiProperty({ type: ComplianceDocumentSchema })
  data!: ComplianceDocumentSchema;
}

export class ComplianceDocumentListResponse extends StandardApiResponse<ComplianceDocumentSchema[]> {
  @ApiProperty({ type: ComplianceDocumentSchema, isArray: true })
  data!: ComplianceDocumentSchema[];
}

export class ComplianceSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty() valid!: number;
  @ApiProperty() expiringSoon!: number;
  @ApiProperty() expired!: number;
  @ApiProperty({ description: "(valid + expiringSoon) / total, rounded; 100 when there are no documents" })
  complianceRatePercent!: number;
}

export class ComplianceSummaryResponse extends StandardApiResponse<ComplianceSummarySchema> {
  @ApiProperty({ type: ComplianceSummarySchema })
  data!: ComplianceSummarySchema;
}

export class ComplianceDocumentTypesResponse extends StandardApiResponse<string[]> {
  @ApiProperty({ type: String, isArray: true })
  data!: string[];
}

/* ── Financials ───────────────────────────────────────────────────────── */

export class CostBreakdownSchema {
  @ApiProperty() fuel!: number;
  @ApiProperty() maintenance!: number;
  @ApiProperty() wages!: number;
  @ApiProperty() insurance!: number;
  @ApiProperty() depreciation!: number;
  @ApiProperty() other!: number;
}

export class VehicleProfitabilitySchema {
  @ApiProperty() vehicleId!: string;
  @ApiProperty() plateNumber!: string;
  @ApiProperty() name!: string;
  @ApiProperty() revenue!: number;
  @ApiProperty() fuelCost!: number;
  @ApiProperty() maintenanceCost!: number;
  @ApiProperty() fixedCosts!: number;
  @ApiProperty() totalCost!: number;
  @ApiProperty() profit!: number;
  @ApiProperty() marginPercent!: number;
  @ApiProperty({
    enum: ["excellent", "good", "marginal", "loss_making", "unscored"],
    description: "unscored when the vehicle had no revenue and no cost in the period",
  })
  tier!: "excellent" | "good" | "marginal" | "loss_making" | "unscored";
  @ApiProperty({ enum: ["excellent", "good", "marginal", "loss_making", "unscored"], description: "Same value as tier" })
  status!: "excellent" | "good" | "marginal" | "loss_making" | "unscored";
  @ApiProperty({ type: Number, nullable: true, description: "0-100; null when the vehicle is unscored" })
  score!: number | null;
  @ApiProperty({ type: CostBreakdownSchema }) costBreakdown!: CostBreakdownSchema;
  @ApiProperty() jobCount!: number;
  @ApiProperty() kmDriven!: number;
}

export class VehicleProfitabilityListResponse extends StandardApiResponse<VehicleProfitabilitySchema[]> {
  @ApiProperty({ type: VehicleProfitabilitySchema, isArray: true })
  data!: VehicleProfitabilitySchema[];
}

export class TierDistributionSchema {
  @ApiProperty() excellent!: number;
  @ApiProperty() good!: number;
  @ApiProperty() marginal!: number;
  @ApiProperty() loss_making!: number;
  @ApiProperty({ description: "Vehicles with no revenue and no cost in the period" }) unscored!: number;
}

export class FinancialSummarySchema {
  @ApiProperty() totalRevenue!: number;
  @ApiProperty() totalCost!: number;
  @ApiProperty() totalProfit!: number;
  @ApiProperty() avgMarginPercent!: number;
  @ApiProperty({ type: Number, nullable: true, description: "Average over scored vehicles only; null when none was scored" })
  avgScore!: number | null;
  @ApiProperty() vehicleCount!: number;
  @ApiProperty({ type: CostBreakdownSchema }) costBreakdown!: CostBreakdownSchema;
  @ApiProperty({ type: TierDistributionSchema }) tierDistribution!: TierDistributionSchema;
}

export class FinancialStatementSchema {
  @ApiProperty() generatedAt!: string;
  @ApiProperty() periodMonths!: number;
  @ApiProperty({ type: FinancialSummarySchema }) summary!: FinancialSummarySchema;
  @ApiProperty({ type: VehicleProfitabilitySchema, isArray: true }) vehicles!: VehicleProfitabilitySchema[];
}

export class FinancialStatementResponse extends StandardApiResponse<FinancialStatementSchema> {
  @ApiProperty({ type: FinancialStatementSchema })
  data!: FinancialStatementSchema;
}

export class FinancialSummaryResponse extends StandardApiResponse<FinancialSummarySchema> {
  @ApiProperty({ type: FinancialSummarySchema })
  data!: FinancialSummarySchema;
}

export class FinancialConfigSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() vehicleId!: string;
  @ApiProperty({ nullable: true }) monthlyWagesNgn!: number | null;
  @ApiProperty({ nullable: true }) monthlyInsuranceNgn!: number | null;
  @ApiProperty({ nullable: true }) monthlyDepreciationNgn!: number | null;
  @ApiProperty({ nullable: true }) monthlyParkingNgn!: number | null;
  @ApiProperty({ nullable: true }) monthlyOtherNgn!: number | null;
  @ApiProperty({ nullable: true }) fuelEstimateNgnPerMonth!: number | null;
  @ApiProperty({ nullable: true }) maintenanceEstimateNgnPerMonth!: number | null;
  @ApiProperty({ enum: ["fixed_monthly", "per_trip", "per_kilometer", "hybrid"], nullable: true })
  driverWageAllocationMethod!: "fixed_monthly" | "per_trip" | "per_kilometer" | "hybrid" | null;
  @ApiProperty({ nullable: true }) monthlyDriverWageNgn!: number | null;
  @ApiProperty({ nullable: true }) assetPurchasePriceNgn!: number | null;
  @ApiProperty({ nullable: true }) assetPurchaseDate!: string | null;
  @ApiProperty({ nullable: true }) assetUsefulLifeMonths!: number | null;
  @ApiProperty({ nullable: true }) assetSalvageValueNgn!: number | null;
  @ApiProperty({ enum: ["straight_line", "declining_balance"], nullable: true })
  depreciationMethod!: "straight_line" | "declining_balance" | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class FinancialConfigResponse extends StandardApiResponse<FinancialConfigSchema> {
  @ApiProperty({ type: FinancialConfigSchema })
  data!: FinancialConfigSchema;
}

export class FinancialConfigNullableResponse extends StandardApiResponse<FinancialConfigSchema | null> {
  @ApiProperty({ type: FinancialConfigSchema, nullable: true })
  data!: FinancialConfigSchema | null;
}

export class FinancialConfigListResponse extends StandardApiResponse<FinancialConfigSchema[]> {
  @ApiProperty({ type: FinancialConfigSchema, isArray: true })
  data!: FinancialConfigSchema[];
}

/* ── Carriers / Data Bundles catalog ────────────────────────────────────── */

export class CarrierSchema {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() code!: string;
  @ApiProperty() status!: string;
}

export class DataBundleSchema {
  @ApiProperty() id!: string;
  @ApiProperty() carrierId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() planType!: string;
  @ApiProperty({ nullable: true }) dataAllowanceMb!: number | null;
  @ApiProperty() priceNgn!: number;
  @ApiProperty() status!: string;
}

export class CarrierListResponse extends StandardApiResponse<CarrierSchema[]> {
  @ApiProperty({ type: CarrierSchema, isArray: true })
  data!: CarrierSchema[];
}

export class DataBundleListResponse extends StandardApiResponse<DataBundleSchema[]> {
  @ApiProperty({ type: DataBundleSchema, isArray: true })
  data!: DataBundleSchema[];
}

/* ── Fuel summary ─────────────────────────────────────────────────────── */

export class FuelSummarySchema {
  @ApiProperty() totalLitres!: number;
  @ApiProperty() totalCostNgn!: number;
  @ApiProperty() avgPricePerLitre!: number;
  @ApiProperty() transactionCount!: number;
}

export class FuelSummaryResponse extends StandardApiResponse<FuelSummarySchema> {
  @ApiProperty({ type: FuelSummarySchema })
  data!: FuelSummarySchema;
}

/* ── Audit ────────────────────────────────────────────────────────────── */

export class AuditEntrySchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ enum: ["job", "vehicle", "driver", "device", "fuel", "alert", "document", "geofence"] })
  entityType!: "job" | "vehicle" | "driver" | "device" | "fuel" | "alert" | "document" | "geofence";
  @ApiProperty() entityId!: string;
  @ApiProperty() action!: string;
  @ApiProperty() actorId!: string;
  @ApiProperty({ type: "object", additionalProperties: true }) metadata!: Record<string, unknown>;
  @ApiProperty() occurredAt!: string;
}

export class AuditEntryListResponse extends StandardApiResponse<AuditEntrySchema[]> {
  @ApiProperty({ type: AuditEntrySchema, isArray: true })
  data!: AuditEntrySchema[];
}

/* ── Service categories ───────────────────────────────────────────────── */

export class ServiceCategoryListResponse extends StandardApiResponse<string[]> {
  @ApiProperty({ type: String, isArray: true })
  data!: string[];
}

/* ── Maintenance settings ─────────────────────────────────────────────── */

export class MaintenanceSettingsSchema {
  @ApiProperty({ enum: ["allow", "warn", "block"] }) dispatchOverdueAction!: "allow" | "warn" | "block";
  @ApiProperty({ enum: ["allow", "warn", "block"] }) dispatchDueAction!: "allow" | "warn" | "block";
  @ApiProperty({ minimum: 1, maximum: 30 }) warnDaysBefore!: number;
}

export class MaintenanceSettingsResponse extends StandardApiResponse<MaintenanceSettingsSchema> {
  @ApiProperty({ type: MaintenanceSettingsSchema })
  data!: MaintenanceSettingsSchema;
}

export class FuelMonitoringSettingsSchema {
  @ApiProperty() fuelAnomalyAlertsEnabled!: boolean;
  @ApiProperty({ minimum: 1, maximum: 100, description: "Percentage points lost within 30 minutes" }) fuelDropThresholdPercent!: number;
}

export class FuelMonitoringSettingsResponse extends StandardApiResponse<FuelMonitoringSettingsSchema> {
  @ApiProperty({ type: FuelMonitoringSettingsSchema })
  data!: FuelMonitoringSettingsSchema;
}

export class DispatchEligibilitySchema {
  @ApiProperty() eligible!: boolean;
  @ApiProperty({ nullable: true, type: String }) blockReason!: string | null;
  @ApiProperty({ type: String, isArray: true }) warnings!: string[];
  @ApiProperty() overdueCount!: number;
  @ApiProperty() dueCount!: number;
}

export class DispatchEligibilityResponse extends StandardApiResponse<DispatchEligibilitySchema> {
  @ApiProperty({ type: DispatchEligibilitySchema })
  data!: DispatchEligibilitySchema;
}
