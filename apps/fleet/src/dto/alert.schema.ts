import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { ALERT_SEVERITIES, ALERT_STATUSES } from "../contexts/fleet/alerts/domain/alert.entity";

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
