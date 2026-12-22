import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsIP,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { COST_KINDS } from '../platform-usage-events';
import {
  TOTALS_GROUP_FIELDS,
  TOTALS_INTERVALS,
  type TotalsGroupField,
  type TotalsInterval,
} from '../contexts/platform-usage/domain/platform-usage-query';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const NON_EMPTY = /\S/;

export class UsageEventFiltersDto {
  @ApiPropertyOptional({ description: 'Lagos day, YYYY-MM-DD, inclusive' }) @IsOptional() @Matches(DAY) from?: string;
  @ApiPropertyOptional({ description: 'Lagos day, YYYY-MM-DD, inclusive' }) @IsOptional() @Matches(DAY) to?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tenantId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() licencePeriodId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() kind?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() provider?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() actorId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() reasonCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() linkedType?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() linkedId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() outcome?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() paidFrom?: string;
}

export class UsageEventListQueryDto extends UsageEventFiltersDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Type(() => Number) page?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(200) @Type(() => Number) limit?: number;
}

const splitList = ({ value }: { value: unknown }) =>
  (Array.isArray(value) ? value : String(value ?? '').split(','))
    .map((part) => String(part).trim())
    .filter(Boolean);

export class UsageTotalsQueryDto extends UsageEventFiltersDto {
  @ApiPropertyOptional({ description: `Comma-separated: ${TOTALS_GROUP_FIELDS.join(', ')}` })
  @IsOptional()
  @Transform(splitList)
  @IsIn([...TOTALS_GROUP_FIELDS], { each: true })
  groupBy?: TotalsGroupField[];

  @ApiPropertyOptional({ enum: TOTALS_INTERVALS }) @IsOptional() @IsIn([...TOTALS_INTERVALS]) interval?: TotalsInterval;

  @ApiPropertyOptional({ description: 'true leaves corrections out, showing what was first logged' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  gross?: boolean;
}

export class UsageExportQueryDto extends UsageEventFiltersDto {
  @ApiPropertyOptional({ description: 'IANA zone for the times in the file' }) @IsOptional() @IsString() timeZone?: string;
}

export class ReverseUsageEventDto {
  @ApiProperty() @IsString() @Matches(NON_EMPTY) @MaxLength(500) reason!: string;
}

export class InvoiceFiltersDto {
  @ApiPropertyOptional() @IsOptional() @IsString() provider?: string;
  @ApiPropertyOptional({ enum: COST_KINDS }) @IsOptional() @IsIn([...COST_KINDS]) costKind?: string;
  @ApiPropertyOptional({ description: 'YYYY-MM' }) @IsOptional() @Matches(MONTH) month?: string;
}

export class ProviderInvoiceDto {
  @ApiProperty() @IsString() @Matches(NON_EMPTY) @MaxLength(64) provider!: string;
  @ApiProperty({ enum: COST_KINDS }) @IsIn([...COST_KINDS]) costKind!: (typeof COST_KINDS)[number];
  @ApiProperty({ description: 'The unit usage is logged in, e.g. sms_segment, check, positions' })
  @IsString() @Matches(NON_EMPTY) @MaxLength(24) unitName!: string;
  @ApiProperty({ description: 'YYYY-MM' }) @Matches(MONTH) month!: string;
  @ApiProperty() @IsString() @Matches(NON_EMPTY) @MaxLength(200) invoiceReference!: string;
  @ApiProperty({ description: 'Naira' }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amountNaira!: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) billedUnits?: number;
  @ApiPropertyOptional() @IsOptional() @IsObject() details?: Record<string, unknown>;
}

export class IngestIpDto {
  @ApiProperty() @IsString() @Matches(NON_EMPTY) @MaxLength(64) provider!: string;
  @ApiProperty() @IsIP() ip!: string;
  @ApiProperty({ enum: ['enrolment', 'pool'] }) @IsIn(['enrolment', 'pool']) role!: 'enrolment' | 'pool';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) pool?: string;
  @ApiProperty({ description: 'YYYY-MM' }) @Matches(MONTH) month!: string;
  @ApiProperty({ description: 'YYYY-MM-DD' }) @Matches(DAY) startDate!: string;
  @ApiPropertyOptional({ description: 'YYYY-MM-DD' }) @IsOptional() @Matches(DAY) endDate?: string;
}

export class ReconcileDto {
  @ApiProperty() @IsString() @Matches(NON_EMPTY) @MaxLength(64) provider!: string;
  @ApiProperty({ enum: COST_KINDS }) @IsIn([...COST_KINDS]) costKind!: (typeof COST_KINDS)[number];
  @ApiProperty() @IsString() @Matches(NON_EMPTY) @MaxLength(24) unitName!: string;
  @ApiProperty({ description: 'YYYY-MM' }) @Matches(MONTH) month!: string;
}
