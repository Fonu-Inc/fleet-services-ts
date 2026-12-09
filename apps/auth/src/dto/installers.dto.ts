import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { INSTALLER_REPORT_REASONS } from '../contexts/installation/domain/ports/installer-reports.port';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NIGERIAN_STATES } from '@shared/nigeria';
import {
  INSTALLER_CAPABILITIES,
  MAX_ACTIVE_JOBS_LIMIT,
} from '../contexts/installation/domain/installer';

const CAPABILITIES = Object.keys(INSTALLER_CAPABILITIES);

export class CreateInstallerDto {
  @ApiProperty({ example: 'Tunde' })
  @IsString()
  @MaxLength(60)
  firstName!: string;

  @ApiProperty({ example: 'Akinwale' })
  @IsString()
  @MaxLength(60)
  lastName!: string;

  @ApiProperty({ example: 'tunde.akinwale@example.com' })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ example: '+2348031234567' })
  @IsString()
  @MaxLength(20)
  phoneNumber!: string;

  @ApiPropertyOptional({ enum: NIGERIAN_STATES, example: 'Lagos' })
  @IsOptional()
  @IsString()
  state!: string;

  @ApiPropertyOptional({ example: 'Ikeja', maxLength: 80 })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city!: string;

  @ApiProperty({ type: [String], enum: NIGERIAN_STATES, description: 'States the installer works in' })
  @IsArray()
  @ArrayMaxSize(NIGERIAN_STATES.length)
  @IsString({ each: true })
  serviceAreas!: string[];

  @ApiProperty({ type: [String], enum: CAPABILITIES })
  @IsArray()
  @IsIn(CAPABILITIES, { each: true })
  capabilities!: string[];

  @ApiPropertyOptional({ example: 3, minimum: 1, maximum: MAX_ACTIVE_JOBS_LIMIT, default: 3 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_ACTIVE_JOBS_LIMIT)
  maxActiveJobs?: number;
}

/** The email is the installer's sign-in, so it is never edited here. */
export class UpdateInstallerDto extends PartialType(OmitType(CreateInstallerDto, ['email'] as const)) {}

export class ReportInstallerDto {
  @ApiProperty({ enum: INSTALLER_REPORT_REASONS })
  @IsIn(INSTALLER_REPORT_REASONS as unknown as string[])
  reason!: string;

  @ApiPropertyOptional({ description: 'What happened; required when reason is other.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  details?: string;
}
