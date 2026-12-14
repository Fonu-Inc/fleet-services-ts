import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { PaginationMetaSchema } from "@shared/pagination";
import {
  DRIVER_SCORE_BANDS,
  DRIVER_TRIP_BANDS,
  type DriverScoreBand,
  type DriverTripBand,
} from "../contexts/fleet/drivers/domain/driver-roster";
import { BulkImportSkippedSchema } from "./common.schema";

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
