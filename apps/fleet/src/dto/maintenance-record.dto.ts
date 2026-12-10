import { PartialType } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import {
  MAINTENANCE_RECORD_PRIORITIES,
  MAINTENANCE_RECORD_STATUSES,
  type MaintenanceRecordPriority,
  type MaintenanceRecordStatus,
} from "../maintenance-record.repository";

export class CreateMaintenanceRecordDto {
  /** Vehicle UUID. A plate number is accepted and stored as the UUID; an unknown vehicle is a 404 */
  @IsString()
  @MinLength(1)
  vehicleId!: string;

  /** Type of maintenance performed or scheduled */
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  maintenanceType!: string;

  /** What was serviced, e.g. "Oil Change" */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  serviceCategory?: string | null;

  /** Free-text description */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  /** Lifecycle status; defaults to "scheduled" when omitted or blank */
  @IsOptional()
  @Transform(({ value }) => (value === "" || value === null ? undefined : value))
  @IsIn(MAINTENANCE_RECORD_STATUSES)
  status?: MaintenanceRecordStatus;

  /** Urgency level */
  @IsIn(MAINTENANCE_RECORD_PRIORITIES)
  priority!: MaintenanceRecordPriority;

  /** ISO date the work is scheduled for */
  @IsOptional()
  @IsISO8601()
  scheduledDate?: string | null;

  /** ISO date the work was completed */
  @IsOptional()
  @IsISO8601()
  completedDate?: string | null;

  /** Cost amount */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  cost?: number | null;

  /** Costs are in naira only; defaults to "NGN" when omitted or blank */
  @IsOptional()
  @Transform(({ value }) => (value === "" || value === null ? undefined : value))
  @IsIn(["NGN"])
  currency?: "NGN";

  /** Technician name */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  technician?: string | null;

  /** Workshop or garage doing the work */
  @IsOptional()
  @IsString()
  @MaxLength(150)
  workshop?: string | null;

  /** Internal notes */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class UpdateMaintenanceRecordDto extends PartialType(CreateMaintenanceRecordDto) {}
