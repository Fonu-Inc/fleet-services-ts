import { IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, Min } from "class-validator";
import {
  DEVICE_SETUP_REQUEST_STATUSES,
  TRACKER_TYPES,
  type DeviceSetupRequestStatus,
  type TrackerType,
} from "../contexts/fleet/device-setup-requests/domain/entities/device-setup-request.entity";
import { PaginationQueryDto } from "@shared/pagination";

export class ReviewDeviceSetupStockDto {
  @IsString()
  @MaxLength(255)
  modelId!: string;

  @IsInt()
  @Min(1)
  quantity!: number;

  @IsString()
  @MaxLength(2000)
  useCase!: string;

  @IsOptional()
  @IsArray()
  selections?: unknown[];
}

export class CreateDeviceSetupRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  stockModelId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  stockFingerprint?: string;

  @IsOptional()
  @IsArray()
  stockSelections?: unknown[];

  @IsOptional()
  @IsBoolean()
  waitForRemainder?: boolean;

  /** Optional: the platform picks the hardware when it fulfils the request. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  manufacturer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  model?: string;

  /** Optional: the platform picks the hardware when it fulfils the request. */
  @IsOptional()
  @IsIn(TRACKER_TYPES)
  trackerType?: TrackerType;

  @IsOptional()
  @IsInt()
  @Min(1)
  quantity?: number;

  @IsOptional()
  @IsBoolean()
  simRequired?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  carrierId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  planType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  bundleId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  vehicleId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  preferredDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  preferredTime?: string;

  @IsString()
  @MaxLength(2000)
  useCase!: string;

  /** Devices are collected from a pickup point; delivery is not offered. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  pickupLocationId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  organisationName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  requestingEmail?: string;
}

export class UpdateDeviceSetupRequestStatusDto {
  @IsIn(DEVICE_SETUP_REQUEST_STATUSES)
  status!: DeviceSetupRequestStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class DeviceSetupRequestListQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  query?: string;

  @IsOptional()
  @IsIn(DEVICE_SETUP_REQUEST_STATUSES)
  status?: DeviceSetupRequestStatus;
}

/** A platform status change auth asks for; the tenant scopes the lookup. */
export class PlatformSetupRequestStepDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  tenantId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string | null;
}

export class PlatformSetupRequestAssignDto extends PlatformSetupRequestStepDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  installerId?: string | null;
}

export class PlatformSetupRequestDecisionDto extends PlatformSetupRequestStepDto {
  @IsIn(["awaiting_payment", "rejected"])
  status!: "awaiting_payment" | "rejected";

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  decidedBy!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string | null;

  @IsOptional()
  @IsObject()
  charges?: Record<string, unknown> | null;
}

export class PlatformPaidOrderDto {
  @IsString() @IsNotEmpty() @MaxLength(64) tenantId!: string;
  @IsOptional() @IsString() @MaxLength(255) organisationName!: string | null;
  @IsOptional() @IsString() @MaxLength(320) requestingEmail!: string | null;
  @IsString() @IsNotEmpty() @MaxLength(120) manufacturer!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) model!: string;
  @IsInt() @Min(1) quantity!: number;
  @IsOptional() @IsString() @MaxLength(64) pickupLocationId!: string | null;
  @IsOptional() @IsString() @MaxLength(64) state!: string | null;
  @IsOptional() @IsString() @MaxLength(2000) note?: string | null;
}
