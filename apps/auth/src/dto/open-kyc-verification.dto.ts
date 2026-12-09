import { Type } from 'class-transformer';
import {
  IsArray,
  IsDefined,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  KYC_DOCUMENT_TYPES,
  KYC_SUBJECT_TYPES,
  KYB_VERIFICATION_CHECKS,
  type KybVerificationCheck,
  type KycDocumentType,
  type KycSubjectType,
} from '@auth/kyc';

/** One plate as the applicant gave it; a fleet may need several looked up. */
export class KycVehicleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  registrationNumber!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  chassisNumber?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  expectedOwnerName!: string;
}

/** A document auth can already fetch: the caller uploaded it, auth reads it. */
export class KycDocumentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  documentId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  fileKey!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  mimeType!: string;

  @IsIn(KYC_DOCUMENT_TYPES)
  documentType!: KycDocumentType;
}

export class OpenKycVerificationDto {
  // IsDefined on every required field: validators skip an absent property.
  @IsDefined()
  @IsIn(KYC_SUBJECT_TYPES)
  subjectType!: KycSubjectType;

  @IsDefined()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  subjectId!: string;

  /** Empty on purpose: an enterprise with no registry to ask is still verified. */
  @IsDefined()
  @IsArray()
  @IsIn(KYB_VERIFICATION_CHECKS, { each: true })
  checks!: KybVerificationCheck[];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  organizationName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  contactFullName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  rcNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  taxIdentificationNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  identificationType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  identificationNumber?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => KycVehicleDto)
  vehicles?: KycVehicleDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => KycDocumentDto)
  identificationDocument?: KycDocumentDto;

  /** What a retried call repeats; without one, a start answers the row already running. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  idempotencyKey?: string;
}
