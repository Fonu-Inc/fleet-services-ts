import type { KycDocumentType } from './document-extraction';
import type { KycAuditSubjectType } from './kyc-audit';
import type { KybVerdict, KybVerificationCheck } from './kyc';

export const KYC_SUBJECT_TYPES = [
  'onboarding_application',
  'installer',
  'partner',
] as const;
export type KycSubjectType = (typeof KYC_SUBJECT_TYPES)[number];

/** The trail keeps its coarser vocabulary: an onboarding application is an `application`. */
export function auditSubjectOf(subject: KycSubjectType): KycAuditSubjectType {
  return subject === 'onboarding_application' ? 'application' : subject;
}

export const KYC_VERIFICATION_STATES = [
  'queued',
  'reading_documents',
  'checking',
  'waiting_to_retry',
  'passed',
  'failed',
  'needs_review',
] as const;
export type KycVerificationState = (typeof KYC_VERIFICATION_STATES)[number];

export const KYC_FINAL_STATES = ['passed', 'failed', 'needs_review'] as const;
export type KycFinalState = (typeof KYC_FINAL_STATES)[number];

export function isFinalState(
  state: KycVerificationState,
): state is KycFinalState {
  return (KYC_FINAL_STATES as readonly string[]).includes(state);
}

/** Final states are terminal: reopening one would let a second decision overrule the first. */
const TRANSITIONS: Record<KycVerificationState, readonly KycVerificationState[]> = {
  // Every live state may end in review: a spent attempt budget goes to a person wherever it stopped.
  queued: ['reading_documents', 'checking', 'needs_review'],
  reading_documents: ['checking', 'waiting_to_retry', 'needs_review'],
  // Back to reading: an attempt that died mid-check after an extractor outage reads again.
  checking: ['reading_documents', 'waiting_to_retry', 'passed', 'failed', 'needs_review'],
  waiting_to_retry: ['reading_documents', 'checking', 'needs_review'],
  passed: [],
  failed: [],
  needs_review: [],
};

export class KycTransitionError extends Error {
  constructor(from: KycVerificationState, to: KycVerificationState) {
    super(`a verification cannot move from ${from} to ${to}`);
    this.name = 'KycTransitionError';
  }
}

export function canTransition(
  from: KycVerificationState,
  to: KycVerificationState,
): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(
  from: KycVerificationState,
  to: KycVerificationState,
): void {
  if (!canTransition(from, to)) throw new KycTransitionError(from, to);
}

/** Where a stored identifier came from; a form number outranks a read one. */
export const IDENTIFIER_SOURCES = ['form', 'ocr'] as const;
export type IdentifierSource = (typeof IDENTIFIER_SOURCES)[number];

/** What the OCR step managed, kept so a restart does not read the document twice. */
export const OCR_OUTCOMES = ['not_needed', 'read', 'unavailable', 'unreadable'] as const;
export type OcrOutcome = (typeof OCR_OUTCOMES)[number];

export type KycIdentifier = {
  value: string;
  source: IdentifierSource;
};

export type KycVehicleToCheck = {
  registrationNumber: string;
  chassisNumber: string | null;
  expectedOwnerName: string;
};

export type KycDocumentReference = {
  documentId: string;
  fileKey: string;
  mimeType: string;
  documentType: KycDocumentType;
};

export type KycVerificationRequest = {
  subjectType: KycSubjectType;
  subjectId: string;
  checks: readonly KybVerificationCheck[];
  organizationName?: string | null;
  contactFullName?: string | null;
  rcNumber?: string | null;
  taxIdentificationNumber?: string | null;
  identificationType?: string | null;
  identificationNumber?: string | null;
  vehicles?: readonly KycVehicleToCheck[];
  identificationDocument?: KycDocumentReference | null;
};

export type KycVerification = {
  id: string;
  subjectType: KycSubjectType;
  subjectId: string;
  idempotencyKey: string;
  /** Every check the caller asked for; all of them are required for a pass. */
  checks: readonly KybVerificationCheck[];
  organizationName: string | null;
  contactFullName: string | null;
  rcNumber: string | null;
  taxIdentificationNumber: string | null;
  identificationType: string | null;
  /** Null until the form or the OCR step supplied one; `source` says which. */
  identificationNumber: KycIdentifier | null;
  vehicles: readonly KycVehicleToCheck[];
  identificationDocument: KycDocumentReference | null;
  ocrOutcome: OcrOutcome;
  /** A document reading a form identifier differently; set once and never cleared. */
  contradiction: string | null;
  state: KycVerificationState;
  /** Attempts started, counted when a sweep claims the row. */
  attempts: number;
  nextAttemptAt: Date | null;
  /** Held by one pod until it finishes; expired leases are recovered by the sweep. */
  leaseUntil: Date | null;
  finalStateSavedAt: Date | null;
  deliveredAt: Date | null;
  deliveryAttempts: number;
  createdAt: Date;
  updatedAt: Date;
};

/** One provider answer, kept per check and reference so a retry overwrites it. */
export type KycStoredCheckResult = {
  id: string;
  verificationId: string;
  check: KybVerificationCheck;
  verdict: KybVerdict;
  provider: string;
  /** The applicant's reference as sent to the provider; a plate for a vehicle check. */
  reference: string;
  summary: string;
  /** Why the check is unanswered; never the raw provider payload. */
  failureReason: CheckFailureReason | null;
  checkedAt: Date;
};

/** The engine's own reason for an unanswered check, not a vendor code. */
export const CHECK_FAILURE_REASONS = [
  'no_provider',
  'provider_unavailable',
  'extractor_unavailable',
  'extractor_rejected',
] as const;
export type CheckFailureReason = (typeof CHECK_FAILURE_REASONS)[number];

/** Long enough for one attempt with a 60 s extractor call in it. */
export const KYC_LEASE_MS = 300_000;

/** 1, 2, 4, 8, 15 minutes: five retries after the first attempt. */
export const KYC_RETRY_DELAYS_MINUTES = [1, 2, 4, 8, 15] as const;
export const KYC_MAX_ATTEMPTS = KYC_RETRY_DELAYS_MINUTES.length + 1;

/** Minutes before the next attempt, or null once the five retries are spent. */
export function retryDelayMinutes(attempts: number): number | null {
  return KYC_RETRY_DELAYS_MINUTES[attempts - 1] ?? null;
}

export type KycAssessment =
  | { kind: 'final'; state: KycFinalState }
  | { kind: 'retry' };

/** Which checks could still be asked, and which already have every reference answered. */
export type KycCheckSupport = {
  askable: readonly KybVerificationCheck[];
  complete: readonly KybVerificationCheck[];
};

/**
 * What the answers so far add up to.
 *
 * A contradiction holds an approval back but never softens a refusal: a
 * registry mismatch still fails. Silence never approves — an unanswered check
 * retries while it can still be asked, and only a spent schedule, a missing
 * input or a contradiction sends it to a person.
 */
export function assessVerification(
  verification: KycVerification,
  results: readonly KycStoredCheckResult[],
  support: KycCheckSupport = {
    askable: verification.checks,
    complete: verification.checks.filter((check) =>
      results.some(
        (result) => result.check === check && result.verdict !== 'unavailable',
      ),
    ),
  },
): KycAssessment {
  const notFound = results.filter((result) => result.verdict === 'not_found');
  if (results.some((result) => result.verdict === 'mismatch')) {
    return { kind: 'final', state: 'failed' };
  }
  // A number the applicant typed is theirs to defend; one we read off a photo is not.
  const fromForm = notFound.filter(
    (result) =>
      result.check !== 'identity' ||
      verification.identificationNumber?.source === 'form',
  );
  if (fromForm.length > 0) return { kind: 'final', state: 'failed' };

  if (verification.contradiction) return { kind: 'final', state: 'needs_review' };

  if (verification.checks.includes('identity')) {
    if (!verification.identificationType) {
      return { kind: 'final', state: 'needs_review' };
    }
    if (!verification.identificationNumber) {
      // Only an extractor outage is worth waiting for; a bad or absent document is not.
      return verification.ocrOutcome === 'unavailable'
        ? { kind: 'retry' }
        : { kind: 'final', state: 'needs_review' };
    }
  }

  const unanswered = verification.checks.filter(
    (check) => !support.complete.includes(check),
  );
  // A check with no input to send can never answer itself: a person decides it now.
  if (unanswered.some((check) => support.askable.includes(check))) {
    return { kind: 'retry' };
  }
  if (unanswered.length > 0) return { kind: 'final', state: 'needs_review' };

  if (notFound.length > 0) return { kind: 'final', state: 'needs_review' };
  return { kind: 'final', state: 'passed' };
}
