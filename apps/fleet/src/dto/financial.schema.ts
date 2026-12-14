import { ApiProperty } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";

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
