import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { ALERT_SEVERITIES } from "../contexts/fleet/alerts/domain/alert.entity";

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
