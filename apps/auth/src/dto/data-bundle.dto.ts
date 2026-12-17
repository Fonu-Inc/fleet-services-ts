import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize, IsArray, IsEmail, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import type { PaymentMethod } from '../contexts/onboarding/domain/payment-method';
import { normalizeMtnNumber } from '../contexts/sims/application/use-cases/telecom-master.use-cases';
import {
  TRANSACTION_HISTORY_STATUSES, TRANSACTION_HISTORY_TYPES, type TransactionHistoryStatus, type TransactionHistoryType,
} from '../transaction-history.repository';

/** The payment methods a wallet top-up can be paid with: mobile money only. */
export const MOBILE_MONEY_PROVIDERS = ['mtn_momo'] as const satisfies readonly PaymentMethod[];

const MTN_NUMBER_MESSAGE = 'mobileNumber must be an MTN Nigeria mobile number, e.g. 08031234567';
const toMtnNumber = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeMtnNumber(value) ?? value : value;

export class TopUpWalletDto {
  @ApiProperty({ description: 'Amount in Naira' }) @IsNumber() @Min(1) amount!: number;
  @ApiProperty({ enum: MOBILE_MONEY_PROVIDERS }) @IsIn(MOBILE_MONEY_PROVIDERS) mobileMoneyProvider!: string;
  @ApiProperty({ example: '08031234567', description: 'MTN Nigeria number; stored as 234XXXXXXXXXX' })
  @Transform(toMtnNumber) @IsString() @Matches(/^234\d{10}$/, { message: MTN_NUMBER_MESSAGE }) mobileNumber!: string;
}

export class SaveSpendingLimitDto {
  @ApiProperty({ description: 'Monthly limit in Naira' }) @IsNumber() @Min(0) monthlyLimit!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(28) resetDayOfMonth!: number;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsEmail() alertEmail?: string | null;
  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsInt({ each: true }) notifyAtPercentages?: number[];
}

export class SaveAutoTopUpDto {
  @ApiProperty({ description: 'Threshold in Naira' }) @IsNumber() @Min(0) thresholdAmount!: number;
  @ApiProperty({ description: 'Top-up amount in Naira' }) @IsNumber() @Min(1) topUpAmount!: number;
  @ApiProperty({ enum: MOBILE_MONEY_PROVIDERS }) @IsIn(MOBILE_MONEY_PROVIDERS) paymentProvider!: string;
  @ApiProperty({ example: '08031234567', description: 'MTN Nigeria number; stored as 234XXXXXXXXXX' })
  @Transform(toMtnNumber) @IsString() @Matches(/^234\d{10}$/, { message: MTN_NUMBER_MESSAGE }) mobileNumber!: string;
}

export class AllocateBundleDto {
  @ApiProperty() @IsString() carrierId!: string;
  @ApiProperty() @IsString() planType!: string;
  @ApiProperty() @IsString() bundleId!: string;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) @MinLength(1, { each: true }) mobileNumbers!: string[];
  @ApiPropertyOptional({ description: 'Client key making a retry return the original purchase' }) @IsOptional() @IsString() @MinLength(1) @MaxLength(100) idempotencyKey?: string;
}

export class ListAllocationsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() status?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) billingCycles?: string[];
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Type(() => Number) page?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100) @Type(() => Number) limit?: number;
  @ApiPropertyOptional({ enum: ['csv', 'xlsx'] }) @IsOptional() @IsIn(['csv', 'xlsx']) format?: 'csv' | 'xlsx';
}

export class ListTransactionsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() status?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) carriers?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() startDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() endDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Type(() => Number) page?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100) @Type(() => Number) limit?: number;
  @ApiPropertyOptional({ enum: ['csv', 'xlsx'] }) @IsOptional() @IsIn(['csv', 'xlsx']) format?: 'csv' | 'xlsx';
}

export class TransactionHistoryQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional({ enum: TRANSACTION_HISTORY_STATUSES }) @IsOptional() @IsIn(TRANSACTION_HISTORY_STATUSES) status?: TransactionHistoryStatus;
  @ApiPropertyOptional({ enum: TRANSACTION_HISTORY_TYPES }) @IsOptional() @IsIn(TRANSACTION_HISTORY_TYPES) type?: TransactionHistoryType;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) carriers?: string[];
  @ApiPropertyOptional({ description: 'ISO 8601 instant, inclusive' }) @IsOptional() @IsISO8601() startDate?: string;
  @ApiPropertyOptional({ description: 'ISO 8601 instant, inclusive' }) @IsOptional() @IsISO8601() endDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Type(() => Number) page?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100) @Type(() => Number) limit?: number;
  @ApiPropertyOptional({ enum: ['csv', 'xlsx'] }) @IsOptional() @IsIn(['csv', 'xlsx']) format?: 'csv' | 'xlsx';
}

export class AnalyticsRangeDto {
  @ApiPropertyOptional({ enum: ['7d', '30d', '90d', 'custom'] })
  @IsOptional() @IsIn(['7d', '30d', '90d', 'custom']) range?: '7d' | '30d' | '90d' | 'custom';
  @ApiPropertyOptional() @IsOptional() @IsString() startDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() endDate?: string;
}

export class ListBundleRatesQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) carriers?: string[];
  @ApiPropertyOptional() @IsOptional() @IsString() planType?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Type(() => Number) page?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100) @Type(() => Number) limit?: number;
  @ApiPropertyOptional({ enum: ['csv', 'xlsx'] }) @IsOptional() @IsIn(['csv', 'xlsx']) format?: 'csv' | 'xlsx';
}

export class WalletLedgerQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() category?: string;
  @ApiPropertyOptional({ enum: ['debit', 'credit'] }) @IsOptional() @IsIn(['debit', 'credit']) direction?: 'debit' | 'credit';
  @ApiPropertyOptional({ description: 'ISO 8601 instant, inclusive' }) @IsOptional() @IsISO8601() from?: string;
  @ApiPropertyOptional({ description: 'ISO 8601 instant, inclusive' }) @IsOptional() @IsISO8601() to?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Type(() => Number) page?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100) @Type(() => Number) limit?: number;
}

export class CrossTenantLedgerQueryDto extends WalletLedgerQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() query?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tenantId?: string;
}
