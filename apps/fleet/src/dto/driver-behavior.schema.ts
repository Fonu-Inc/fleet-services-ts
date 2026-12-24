import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { PaginationMetaSchema } from "@shared/pagination";
import { DRIVER_SCORE_BANDS, type DriverScoreBand } from "../contexts/fleet/drivers/domain/driver-roster";
import {
  BEHAVIOR_EVENT_TYPES,
  BEHAVIOR_SEVERITIES,
  type BehaviorEventType,
  type BehaviorSeverity,
} from "../contexts/fleet/drivers/domain/driver-behavior";

export class BehaviorEventCountsSchema {
  hardBrake!: number;
  hardAccel!: number;
  sharpTurn!: number;
  speeding!: number;
  total!: number;
  critical!: number;
}

export class BehaviorScoresSchema {
  /** 100 minus the points lost to every violation of a switched-on type, 0-100. Null when the driver has no events in the period */
  @ApiProperty({ type: Number, nullable: true })
  overall!: number | null;
  /** Habits counted in overall: those whose violation type has an active rule. The others stay 100 and do not count */
  @ApiProperty({ enum: ["braking", "speed", "acceleration", "cornering"], isArray: true, required: false })
  dimensions?: Array<"braking" | "speed" | "acceleration" | "cornering">;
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
  /** What each habit is marked out of: 100, or 0 when its violation type is switched off */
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

export class RecordedBehaviorEventResponse extends StandardApiResponse<RecordedBehaviorEventSchema | null> {
  @ApiProperty({ type: RecordedBehaviorEventSchema, nullable: true, description: "Null when no active violation rule covers the type, so the event was not recorded" })
  data!: RecordedBehaviorEventSchema | null;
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
