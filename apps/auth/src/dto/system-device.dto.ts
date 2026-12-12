import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  DEVICE_LIFECYCLE_STATUSES,
  DEVICE_PROTOCOLS,
  DEVICE_STATUSES,
} from '@shared/devices';

export class UpdateSystemDeviceDto {
  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  manufacturer?: string;

  @ApiPropertyOptional({ maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  model?: string;

  @ApiPropertyOptional({ maxLength: 32 })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  firmwareVersion?: string;

  @ApiPropertyOptional({ enum: [...DEVICE_PROTOCOLS] })
  @IsOptional()
  @IsIn(DEVICE_PROTOCOLS)
  protocol?: string;

  @ApiPropertyOptional({ enum: [...DEVICE_LIFECYCLE_STATUSES] })
  @IsOptional()
  @IsIn(DEVICE_LIFECYCLE_STATUSES)
  lifecycleStatus?: string;

  @ApiPropertyOptional({ enum: [...DEVICE_STATUSES] })
  @IsOptional()
  @IsIn(DEVICE_STATUSES)
  status?: string;
}

export class AssignSystemDevicesDto {
  @ApiProperty({ maxLength: 64 })
  @IsString()
  @MaxLength(64)
  tenantId!: string;

  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  deviceIds!: string[];

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class RetryDeviceProvisioningDto {
  @ApiPropertyOptional({ type: [String], maxItems: 500, description: 'Omit or leave empty to retry every failed device' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, { each: true, message: 'each device id must be a valid id' })
  deviceIds?: string[];
}
