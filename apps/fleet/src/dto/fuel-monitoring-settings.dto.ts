import { ApiProperty } from "@nestjs/swagger";
import { IsBoolean, IsInt, Max, Min } from "class-validator";
import { FUEL_DROP_THRESHOLD_MAX, FUEL_DROP_THRESHOLD_MIN } from "../fuel-monitoring.repository";

export class UpdateFuelMonitoringSettingsDto {
  @ApiProperty({ example: true, description: "Raise a fuel_drop alert when a vehicle's fuel falls faster than the threshold" })
  @IsBoolean()
  fuelAnomalyAlertsEnabled!: boolean;

  @ApiProperty({ minimum: FUEL_DROP_THRESHOLD_MIN, maximum: FUEL_DROP_THRESHOLD_MAX, example: 15, description: "Percentage points lost within 30 minutes" })
  @IsInt()
  @Min(FUEL_DROP_THRESHOLD_MIN)
  @Max(FUEL_DROP_THRESHOLD_MAX)
  fuelDropThresholdPercent!: number;
}
