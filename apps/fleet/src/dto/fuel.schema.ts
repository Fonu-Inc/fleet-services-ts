import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { FUEL_BUDGET_PERIODS, type BudgetPeriodType } from "../contexts/fleet/fuel/domain/fuel-budget-period";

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

export class FuelMonitoringSettingsSchema {
  @ApiProperty() fuelAnomalyAlertsEnabled!: boolean;
  @ApiProperty({ minimum: 1, maximum: 100, description: "Percentage points lost within 30 minutes" }) fuelDropThresholdPercent!: number;
}

export class FuelMonitoringSettingsResponse extends StandardApiResponse<FuelMonitoringSettingsSchema> {
  @ApiProperty({ type: FuelMonitoringSettingsSchema })
  data!: FuelMonitoringSettingsSchema;
}
