// Domain ports and types; nothing here imports onboarding.
export {
  KYB_VERIFICATION,
  KYB_VERDICTS,
  KYB_VERIFICATION_CHECKS,
  referenceOf,
  unavailable,
  type CacRegistrationQuery,
  type IdentityQuery,
  type KybCheckResult,
  type KybVerdict,
  type KybVerification,
  type KybVerificationCheck,
  type KycCheckArgs,
  type KycCheckQuery,
  KYC_IDENTIFICATION_TYPES,
  type KycIdentificationType,
  type TaxIdentificationQuery,
  type VehicleRegistrationQuery,
} from './domain/kyc';
export {
  DOCUMENT_EXTRACTOR,
  EXTRACTION_FIELDS,
  KYC_DOCUMENT_TYPES,
  type DocumentExtraction,
  type DocumentExtractor,
  type DocumentToExtract,
  type ExtractedField,
  type ExtractionField,
  type KycDocumentType,
} from './domain/document-extraction';
export {
  FAILOVER_REASONS,
  KYC_PROVIDER_FAILURES,
  isFailoverReason,
  KycProviderName,
  type KycProvider,
  type KycProviderFailure,
  type KycProviderOutcome,
} from './domain/provider';
export {
  KYC_AUDIT_EVENTS,
  KYC_AUDIT_OUTCOMES,
  KYC_AUDIT_SUBJECT_TYPES,
  KYC_AUDIT_REPOSITORY,
  type KycAuditEntry,
  type KycAuditEvent,
  type KycAuditLog,
  type KycAuditOutcome,
  type KycAuditRepository,
  type KycAuditSubjectType,
  type KycCallContext,
} from './domain/kyc-audit';
export { maskIdentifier } from './domain/masking';

// Adapters stay private so a vendor can be replaced without onboarding noticing.

export { KycModule } from './kyc.module';
