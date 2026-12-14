import { ApiProperty } from "@nestjs/swagger";
import { ErrorResponse, StandardApiResponse } from "@shared/openapi";
import { FATIGUE_RISK_LEVELS, type FatigueRiskLevel } from "../contexts/fleet/drivers/domain/driver-fatigue";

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
