// Domain ports and types. Onboarding imports these from here; nothing in this
// context imports onboarding.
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
  type KycCheckQuery,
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

// Which adapters, repository or breaker exists is this context's business: the
// barrel offers the ports (above) and the module (below), so onboarding cannot
// reach a vendor class and a future PR can replace one without touching it.

// The module itself
export { KycModule } from './kyc.module';
