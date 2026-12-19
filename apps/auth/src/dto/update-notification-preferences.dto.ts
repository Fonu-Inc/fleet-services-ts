import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsOptional } from "class-validator";
import { DRIVING_INSIGHTS_FREQUENCIES, type DrivingInsightsFrequency } from "../contexts/auth/session/domain/ports/user-repository.port";

export class UpdateNotificationPreferencesDto {
  @IsOptional()
  @IsBoolean()
  smsAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  pushAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  incidentAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  jobAssignment?: boolean;

  @IsOptional()
  @IsBoolean()
  jobCompletion?: boolean;

  @IsOptional()
  @IsBoolean()
  maintenanceReminders?: boolean;

  @IsOptional()
  @IsBoolean()
  fuelAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  geofenceAlerts?: boolean;

  @IsOptional()
  @IsBoolean()
  emailDigest?: boolean;

  @IsOptional()
  @IsBoolean()
  deviceInsights?: boolean;

  @ApiPropertyOptional({ description: "Alerts when a tracker stops reporting" })
  @IsOptional()
  @IsBoolean()
  deviceOffline?: boolean;

  @ApiPropertyOptional({ description: "Alerts when a vehicle starts moving" })
  @IsOptional()
  @IsBoolean()
  vehicleMovement?: boolean;

  @ApiPropertyOptional({ description: "Alerts when a tracker's battery runs low" })
  @IsOptional()
  @IsBoolean()
  deviceBattery?: boolean;

  @ApiPropertyOptional({ enum: DRIVING_INSIGHTS_FREQUENCIES, description: "How often the driving insights report is sent by email and in-app" })
  @IsOptional()
  @IsIn(DRIVING_INSIGHTS_FREQUENCIES)
  drivingInsightsFrequency?: DrivingInsightsFrequency;
}
