import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { StandardApiResponse } from "@shared/openapi";
import { MAINTENANCE_RECORD_PRIORITIES, MAINTENANCE_RECORD_STATUSES } from "../maintenance-record.repository";

export class MaintenanceProfileSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() vehicleId!: string;
  @ApiPropertyOptional({ nullable: true }) vehicleRegistrationNumber?: string | null;
  @ApiPropertyOptional({ nullable: true }) vehiclePlateNumber?: string | null;
  @ApiProperty() serviceType!: string;
  @ApiProperty() serviceLabel!: string;
  @ApiProperty({ enum: ["date", "mileage", "both", "months"] })
  intervalType!: "date" | "mileage" | "both" | "months";
  @ApiProperty({ nullable: true }) intervalDays!: number | null;
  @ApiProperty({ nullable: true }) intervalMonths!: number | null;
  @ApiProperty({ nullable: true }) intervalKm!: number | null;
  @ApiProperty({ nullable: true }) lastServiceDate!: string | null;
  @ApiProperty({ nullable: true }) lastServiceMileage!: number | null;
  @ApiProperty({ nullable: true }) currentMileage!: number | null;
  @ApiProperty({ enum: ["telemetry", "manual"] })
  mileageSource!: "telemetry" | "manual";
  @ApiProperty({ nullable: true }) nextDueDate!: string | null;
  @ApiProperty({ nullable: true }) nextDueMileage!: number | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
  @ApiProperty({ enum: ["overdue", "due", "upcoming", "completed"] })
  lifecycleStatus!: "overdue" | "due" | "upcoming" | "completed";
}

export class MaintenanceProfileResponse extends StandardApiResponse<MaintenanceProfileSchema> {
  @ApiProperty({ type: MaintenanceProfileSchema })
  data!: MaintenanceProfileSchema;
}

export class MaintenanceProfileListResponse extends StandardApiResponse<MaintenanceProfileSchema[]> {
  @ApiProperty({ type: MaintenanceProfileSchema, isArray: true })
  data!: MaintenanceProfileSchema[];
}

export class MaintenanceProfilesSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty() overdue!: number;
  @ApiProperty() due!: number;
  @ApiProperty() upcoming!: number;
  @ApiProperty({ description: "Serviced in the last 30 days; also counted in their lifecycle status" }) completed!: number;
}

export class MaintenanceProfilesSummaryResponse extends StandardApiResponse<MaintenanceProfilesSummarySchema> {
  @ApiProperty({ type: MaintenanceProfilesSummarySchema })
  data!: MaintenanceProfilesSummarySchema;
}

export class MaintenanceRecordSchema {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() vehicleId!: string;
  @ApiPropertyOptional({ nullable: true, description: "Vehicle registration number, joined from the vehicle record" })
  vehicleRegistrationNumber?: string | null;
  @ApiProperty() maintenanceType!: string;
  @ApiProperty({ nullable: true }) serviceCategory!: string | null;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ enum: MAINTENANCE_RECORD_STATUSES })
  status!: "scheduled" | "in_progress" | "completed" | "cancelled";
  @ApiProperty({ enum: MAINTENANCE_RECORD_PRIORITIES })
  priority!: "low" | "medium" | "high" | "critical";
  @ApiProperty({ nullable: true }) scheduledDate!: string | null;
  @ApiProperty({ nullable: true }) completedDate!: string | null;
  @ApiProperty({ nullable: true }) cost!: number | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) technician!: string | null;
  @ApiProperty({ nullable: true, description: "Workshop or garage doing the work" }) workshop!: string | null;
  @ApiProperty({ nullable: true }) notes!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class MaintenanceRecordResponse extends StandardApiResponse<MaintenanceRecordSchema> {
  @ApiProperty({ type: MaintenanceRecordSchema })
  data!: MaintenanceRecordSchema;
}

export class MaintenanceRecordListResponse extends StandardApiResponse<MaintenanceRecordSchema[]> {
  @ApiProperty({ type: MaintenanceRecordSchema, isArray: true })
  data!: MaintenanceRecordSchema[];
}

export class MaintenanceRecordsSummarySchema {
  @ApiProperty() total!: number;
  @ApiProperty() scheduled!: number;
  @ApiProperty() inProgress!: number;
  @ApiProperty() completed!: number;
  @ApiProperty() overdue!: number;
  @ApiProperty() totalCostNgn!: number;
}

export class MaintenanceRecordsSummaryResponse extends StandardApiResponse<MaintenanceRecordsSummarySchema> {
  @ApiProperty({ type: MaintenanceRecordsSummarySchema })
  data!: MaintenanceRecordsSummarySchema;
}

export class ReminderQueuedSchema {
  @ApiProperty() queued!: number;
  @ApiProperty() message!: string;
  @ApiPropertyOptional({ description: "Who the reminder was sent to." }) recipient?: string;
}

export class ReminderQueuedResponse extends StandardApiResponse<ReminderQueuedSchema> {
  @ApiProperty({ type: ReminderQueuedSchema })
  data!: ReminderQueuedSchema;
}

export class ServiceCategoryListResponse extends StandardApiResponse<string[]> {
  @ApiProperty({ type: String, isArray: true })
  data!: string[];
}

export class MaintenanceSettingsSchema {
  @ApiProperty({ enum: ["allow", "warn", "block"] }) dispatchOverdueAction!: "allow" | "warn" | "block";
  @ApiProperty({ enum: ["allow", "warn", "block"] }) dispatchDueAction!: "allow" | "warn" | "block";
  @ApiProperty({ minimum: 1, maximum: 30 }) warnDaysBefore!: number;
}

export class MaintenanceSettingsResponse extends StandardApiResponse<MaintenanceSettingsSchema> {
  @ApiProperty({ type: MaintenanceSettingsSchema })
  data!: MaintenanceSettingsSchema;
}
