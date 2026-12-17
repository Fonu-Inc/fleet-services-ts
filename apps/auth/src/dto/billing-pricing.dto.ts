import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { StandardApiResponse } from '@shared/openapi';

const PRICE_ITEM_TYPES = ['m2m_plan', 'installation_fee', 'telecom_master_sim', 'tracking_device'] as const;

export class CreateLicensePlanDto {
  @ApiPropertyOptional({ description: 'Unique, lowercase letters, digits and underscores. Derived from the name when left out.' })
  @IsOptional() @IsString() @Matches(/^[a-z][a-z0-9_]{1,63}$/) code?: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) description?: string;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Whole naira per account for the first year. Leave out with perDeviceRenewalNgn to sell monthly only.' })
  @IsOptional() @IsInt() @Min(1) perDeviceYear1Ngn?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Whole naira per account at each annual renewal. Set together with perDeviceYear1Ngn.' })
  @IsOptional() @IsInt() @Min(1) perDeviceRenewalNgn?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Whole naira per account per month. Leave out to sell annually only. A plan needs at least one cycle.' })
  @IsOptional() @IsInt() @Min(1) perDeviceMonthlyNgn?: number | null;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(120, { each: true }) components?: string[];
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ description: 'A draft is saved inactive and not offered until it is activated.' })
  @IsOptional() @IsBoolean() isDraft?: boolean;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Recorded annual discount, above 0 and below 100; null clears it. The annual price is not derived from it.' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(99.99) annualDiscountPercent?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Data included per device per month, in MB.' })
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) includedDataMb?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowDataTopUp?: boolean;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Recorded only; renewal follows the fixed lifecycle rules.' })
  @IsOptional() @IsInt() @Min(0) @Max(365) gracePeriodDays?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowAutoRenewal?: boolean;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Recorded only; days between renewal reminders.' })
  @IsOptional() @IsInt() @Min(1) @Max(365) reminderIntervalDays?: number | null;
}

export class UpdateLicensePlanDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) description?: string;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(120, { each: true }) components?: string[];
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Whole naira; null with perDeviceRenewalNgn stops annual billing. A change needs a reason.' })
  @IsOptional() @IsInt() @Min(1) perDeviceYear1Ngn?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Whole naira; null with perDeviceYear1Ngn stops annual billing. A change needs a reason.' })
  @IsOptional() @IsInt() @Min(1) perDeviceRenewalNgn?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Whole naira per account per month; null stops monthly billing. A change needs a reason.' })
  @IsOptional() @IsInt() @Min(1) perDeviceMonthlyNgn?: number | null;
  @ApiPropertyOptional({ description: 'Required when a price changes.' })
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @ApiPropertyOptional({ description: 'YYYY-MM-DD, Africa/Lagos, not in the future. Defaults to today.' })
  @IsOptional() @IsString() effectiveDate?: string;
  @ApiPropertyOptional({ description: 'A draft is saved inactive and not offered until it is activated.' })
  @IsOptional() @IsBoolean() isDraft?: boolean;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Recorded annual discount, above 0 and below 100; null clears it. The annual price is not derived from it.' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(99.99) annualDiscountPercent?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Data included per device per month, in MB.' })
  @IsOptional() @IsInt() @Min(0) @Max(10_000_000) includedDataMb?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowDataTopUp?: boolean;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Recorded only; renewal follows the fixed lifecycle rules.' })
  @IsOptional() @IsInt() @Min(0) @Max(365) gracePeriodDays?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowAutoRenewal?: boolean;
  @ApiPropertyOptional({ type: Number, nullable: true, description: 'Recorded only; days between renewal reminders.' })
  @IsOptional() @IsInt() @Min(1) @Max(365) reminderIntervalDays?: number | null;
}

export class CreatePlanFeatureDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(120) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiPropertyOptional({ description: 'Groups the feature in the catalogue and the plan editor.' })
  @IsOptional() @IsString() @MaxLength(80) category?: string;
  @ApiPropertyOptional({ enum: ['current', 'upcoming'], default: 'current' })
  @IsOptional() @IsIn(['current', 'upcoming']) status?: 'current' | 'upcoming';
  @ApiPropertyOptional({ default: true, description: 'Inactive features are not offered to new plans.' })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdatePlanFeatureDto {
  @ApiPropertyOptional({ description: 'Renaming also renames it in every plan that lists it.' })
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) category?: string;
  @ApiPropertyOptional({ enum: ['current', 'upcoming'] })
  @IsOptional() @IsIn(['current', 'upcoming']) status?: 'current' | 'upcoming';
  @ApiPropertyOptional({ description: 'Plans that already list an inactive feature keep it.' })
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class PlanFeatureViewSchema {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty() category!: string;
  @ApiProperty({ enum: ['current', 'upcoming'] }) status!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() createdAt!: string;
}

export class PlanFeaturesSchema {
  @ApiProperty({ type: [PlanFeatureViewSchema] }) features!: PlanFeatureViewSchema[];
}

export class PlanFeaturesResponse extends StandardApiResponse<PlanFeaturesSchema> {
  @ApiProperty({ type: PlanFeaturesSchema }) data!: PlanFeaturesSchema;
}

export class PlanFeatureSchema {
  @ApiProperty({ type: PlanFeatureViewSchema }) feature!: PlanFeatureViewSchema;
}

export class PlanFeatureResponse extends StandardApiResponse<PlanFeatureSchema> {
  @ApiProperty({ type: PlanFeatureSchema }) data!: PlanFeatureSchema;
}

export class ListLicensePlansQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() q?: string;
  @ApiPropertyOptional({ enum: ['all', 'active', 'inactive', 'draft'], default: 'all' })
  @IsOptional() @IsIn(['all', 'active', 'inactive', 'draft']) status?: 'all' | 'active' | 'inactive' | 'draft';
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class ListPriceHistoryQueryDto {
  @ApiPropertyOptional({ enum: PRICE_ITEM_TYPES })
  @IsOptional() @IsIn(PRICE_ITEM_TYPES) itemType?: (typeof PRICE_ITEM_TYPES)[number];
  @ApiPropertyOptional({ description: 'Plan code, installation_fee or telecom_master_sim.' })
  @IsOptional() @IsString() itemRef?: string;
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ default: 20, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class UpdateInstallationPriceDto {
  @ApiPropertyOptional({ description: 'Whole naira per device for fleet providers, enterprises and aggregators. Omitted keeps the current price.' })
  @IsOptional() @IsInt() @Min(1) enterpriseNgn?: number;
  @ApiPropertyOptional({ description: 'Whole naira per device for owner operators. Omitted keeps the current price.' })
  @IsOptional() @IsInt() @Min(1) ownerOperatorNgn?: number;
  @ApiPropertyOptional({ description: 'Whole naira for the Telecom Master SIM on a new-number application. Omitted keeps the current price.' })
  @IsOptional() @IsInt() @Min(1) telecomMasterSimNgn?: number;
  @ApiPropertyOptional({ description: 'Whole naira for a tracking device bought on its own. Omitted keeps the current price.' })
  @IsOptional() @IsInt() @Min(1) trackingDeviceNgn?: number;
  @ApiPropertyOptional({ description: 'Required when a price changes.' })
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @ApiPropertyOptional({ description: 'YYYY-MM-DD, Africa/Lagos, not in the future. Defaults to today.' })
  @IsOptional() @IsString() effectiveDate?: string;
}

export class LicensePlanViewSchema {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ type: Number, nullable: true }) perDeviceYear1Ngn!: number | null;
  @ApiProperty({ type: Number, nullable: true }) perDeviceRenewalNgn!: number | null;
  @ApiProperty({ type: Number, nullable: true }) perDeviceMonthlyNgn!: number | null;
  @ApiProperty() validityDays!: number;
  @ApiProperty({ description: 'Days a monthly period lasts.' }) monthlyValidityDays!: number;
  @ApiProperty({ type: [String] }) components!: string[];
  @ApiProperty({ type: [String], description: 'The components whose plan feature is upcoming.' }) upcomingComponents!: string[];
  @ApiProperty() isActive!: boolean;
  @ApiProperty({ enum: ['active', 'inactive', 'draft'] }) status!: string;
  @ApiProperty() isDraft!: boolean;
  @ApiProperty({ type: Number, nullable: true }) annualDiscountPercent!: number | null;
  @ApiProperty({ type: Number, nullable: true }) includedDataMb!: number | null;
  @ApiProperty() allowDataTopUp!: boolean;
  @ApiProperty({ type: Number, nullable: true }) gracePeriodDays!: number | null;
  @ApiProperty() allowAutoRenewal!: boolean;
  @ApiProperty({ type: Number, nullable: true }) reminderIntervalDays!: number | null;
  @ApiProperty() sortOrder!: number;
  @ApiProperty({ type: String, nullable: true }) lastPriceChangedAt!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class PriceChangeViewSchema {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: PRICE_ITEM_TYPES }) itemType!: string;
  @ApiProperty() itemRef!: string;
  @ApiProperty({ enum: ['year1', 'renewal', 'enterprise', 'owner_operator', 'unit_price'] }) field!: string;
  @ApiProperty() oldPriceNgn!: number;
  @ApiProperty() newPriceNgn!: number;
  @ApiProperty({ description: 'YYYY-MM-DD' }) effectiveDate!: string;
  @ApiProperty() reason!: string;
  @ApiProperty() changedByUserId!: string;
  @ApiProperty() changedByName!: string;
  @ApiProperty() createdAt!: string;
}

export class LicensePlansPageSchema {
  @ApiProperty({ type: [LicensePlanViewSchema] }) items!: LicensePlanViewSchema[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

export class LicensePlansPageResponse extends StandardApiResponse<LicensePlansPageSchema> {
  @ApiProperty({ type: LicensePlansPageSchema }) data!: LicensePlansPageSchema;
}

export class LicensePlanDetailSchema {
  @ApiProperty({ type: LicensePlanViewSchema }) plan!: LicensePlanViewSchema;
  @ApiProperty({ type: [PriceChangeViewSchema] }) priceHistory!: PriceChangeViewSchema[];
}

export class LicensePlanDetailResponse extends StandardApiResponse<LicensePlanDetailSchema> {
  @ApiProperty({ type: LicensePlanDetailSchema }) data!: LicensePlanDetailSchema;
}

export class LicensePlanActionSchema {
  @ApiProperty({ type: LicensePlanViewSchema }) plan!: LicensePlanViewSchema;
}

export class LicensePlanActionResponse extends StandardApiResponse<LicensePlanActionSchema> {
  @ApiProperty({ type: LicensePlanActionSchema }) data!: LicensePlanActionSchema;
}

export class LicensePlanUpdateSchema {
  @ApiProperty({ type: LicensePlanViewSchema }) plan!: LicensePlanViewSchema;
  @ApiProperty({ type: [PriceChangeViewSchema] }) priceChanges!: PriceChangeViewSchema[];
}

export class LicensePlanUpdateResponse extends StandardApiResponse<LicensePlanUpdateSchema> {
  @ApiProperty({ type: LicensePlanUpdateSchema }) data!: LicensePlanUpdateSchema;
}

export class PriceChangesPageSchema {
  @ApiProperty({ type: [PriceChangeViewSchema] }) items!: PriceChangeViewSchema[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
}

export class PriceChangesPageResponse extends StandardApiResponse<PriceChangesPageSchema> {
  @ApiProperty({ type: PriceChangesPageSchema }) data!: PriceChangesPageSchema;
}

export class InstallationPriceSchema {
  @ApiProperty() enterpriseNgn!: number;
  @ApiProperty() ownerOperatorNgn!: number;
  @ApiProperty({ type: String, nullable: true }) lastChangedAt!: string | null;
  @ApiProperty({ type: [PriceChangeViewSchema] }) priceHistory!: PriceChangeViewSchema[];
  @ApiProperty() telecomMasterSimNgn!: number;
  @ApiProperty({ type: String, nullable: true }) telecomMasterSimLastChangedAt!: string | null;
  @ApiProperty({ type: [PriceChangeViewSchema] }) telecomMasterSimPriceHistory!: PriceChangeViewSchema[];
  @ApiProperty({ type: Number, nullable: true, description: 'Null until an admin sets it.' }) trackingDeviceNgn!: number | null;
  @ApiProperty({ type: String, nullable: true }) trackingDeviceLastChangedAt!: string | null;
}

export class InstallationPriceResponse extends StandardApiResponse<InstallationPriceSchema> {
  @ApiProperty({ type: InstallationPriceSchema }) data!: InstallationPriceSchema;
}
