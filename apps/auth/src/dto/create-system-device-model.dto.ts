import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  SYSTEM_DEVICE_CATALOG_STATUSES,
  SYSTEM_DEVICE_FEATURE_KEYS,
  SYSTEM_DEVICE_PROTOCOL_TYPES,
} from '@auth/device-catalog/domain/device-model-catalog.repository';

export class CreateSystemDeviceModelDto {
  @ApiProperty()
  @IsString()
  @MaxLength(120)
  manufacturer!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(120)
  model!: string;

  @ApiPropertyOptional({ nullable: true, example: 'GPS Tracker' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  deviceType?: string | null;

  @ApiProperty({ enum: SYSTEM_DEVICE_PROTOCOL_TYPES })
  @IsIn(SYSTEM_DEVICE_PROTOCOL_TYPES)
  protocolType!: (typeof SYSTEM_DEVICE_PROTOCOL_TYPES)[number];

  @ApiPropertyOptional({ nullable: true, type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  defaultPort?: number | null;

  @ApiProperty({ enum: SYSTEM_DEVICE_FEATURE_KEYS, isArray: true })
  @IsArray()
  @ArrayUnique()
  @IsIn(SYSTEM_DEVICE_FEATURE_KEYS, { each: true })
  supportedFeatures!: Array<(typeof SYSTEM_DEVICE_FEATURE_KEYS)[number]>;

  @ApiProperty({ enum: SYSTEM_DEVICE_CATALOG_STATUSES })
  @IsIn(SYSTEM_DEVICE_CATALOG_STATUSES)
  status!: (typeof SYSTEM_DEVICE_CATALOG_STATUSES)[number];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  configurationInstructions?: string | null;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  smsCommands?: string[];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  wiringNotes?: string | null;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @IsUrl({ require_tld: false }, { each: true })
  diagramUrls?: string[];
}
