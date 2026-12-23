// Domain ports and types; nothing here imports onboarding.
export {
  KYB_VERIFICATION,
  KYB_VERDICTS,
  KYB_VERIFICATION_CHECKS,
  NO_REGISTRY_FOR_CHECK,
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
export { companyNamesMatch } from './domain/company-name';
export { CONTRADICTION_CONFIDENCE_FLOOR } from './domain/document-check';
export {
  joinPersonName,
  normalizePersonName,
  PERSON_NAME_PART_LABEL,
  personNamePartMismatch,
  personNamePartsMatch,
  personNamesMatch,
  type PersonNamePart,
  type PersonNameParts,
} from './domain/person-name';
export { normalizePlate, vehicleWordsMatch } from './domain/vehicle';
export {
  IDENTIFIER_SOURCES,
  KYC_FINAL_STATES,
  KYC_MAX_ATTEMPTS,
  KYC_RETRY_DELAYS_MINUTES,
  KYC_SUBJECT_TYPES,
  KYC_VERIFICATION_STATES,
  KycTransitionError,
  OCR_OUTCOMES,
  assessVerification,
  assertTransition,
  auditSubjectOf,
  canTransition,
  isFinalState,
  retryDelayMinutes,
  type IdentifierSource,
  type KycAssessment,
  type KycDocumentReference,
  type KycFinalState,
  type KycIdentifier,
  type KycStoredCheckResult,
  type KycSubjectType,
  type KycVehicleToCheck,
  type KycVerification,
  type KycVerificationRequest,
  type KycVerificationState,
  type OcrOutcome,
} from './domain/verification';
export {
  KYC_VERIFICATION_REPOSITORY,
  type KycVerificationRepository,
  type KycVerificationUpdate,
  type NewKycVerification,
} from './domain/verification-repository';

export { KycResultListeners } from './application/kyc-result-listeners';
export { KycVerifications } from './application/kyc-verifications';
export { LivenessSessions, type LivenessOpened } from './application/liveness-sessions';
export {
  LIVENESS_SESSION_REPOSITORY,
  LivenessUnavailableError,
  livenessDone,
  livenessView,
  type LivenessLaunch,
  type LivenessSubject,
  type StoredLivenessSession,
} from './domain/liveness';
export { CHECK_FAILURE_REASONS, type CheckFailureReason } from './domain/verification';
export type { KycResultListener, KycSwitch } from './domain/kyc-result-listener';

// Adapters stay private so a vendor can be replaced without onboarding noticing.

export { KycModule } from './kyc.module';
