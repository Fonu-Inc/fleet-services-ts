import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";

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
