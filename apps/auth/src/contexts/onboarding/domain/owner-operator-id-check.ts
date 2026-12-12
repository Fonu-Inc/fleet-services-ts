import { personNamesMatch, type KybCheckResult } from '@auth/kyc';
import type { StoredOnboardingApplication } from './onboarding-application.repository';
import { OnboardingValidationError } from './onboarding-application.validation';

export const ID_CHECK_REASONS = [
  'reader_not_configured',
  'reader_unavailable',
  'unreadable',
  'name_mismatch',
  'registry_mismatch',
  'registry_not_found',
  'provider_unavailable',
  'registry_unsupported',
] as const;
export type IdCheckReason = (typeof ID_CHECK_REASONS)[number];

export const ID_CHECK_STEPS = ['ocr', 'name_match', 'registry'] as const;
export type IdCheckStepName = (typeof ID_CHECK_STEPS)[number];

export type IdCheckStep = {
  step: IdCheckStepName;
  verdict: 'passed' | 'failed' | 'unavailable';
  summary: string;
  provider: string | null;
};

export type IdCheckVerifier = { id: string; email: string };

/** `review`: read and name-checked, but no registry checks this ID type, so an admin decides. */
export type IdCheckOutcome = 'passed' | 'failed' | 'review';

/** One owner-operator ID card upload and what the checks made of it. */
export type StoredOwnerOperatorIdCheck = {
  id: string;
  applicationId: string;
  documentId: string;
  applicationReference: string;
  outcome: IdCheckOutcome;
  reason: IdCheckReason | null;
  /** Reviewer-facing; the applicant gets `applicantMessage`. */
  summary: string;
  identificationType: string | null;
  /** Masked: only the last four are kept here. */
  identificationNumber: string | null;
  applicantName: string;
  cardName: string | null;
  registryName: string | null;
  provider: string | null;
  steps: IdCheckStep[];
  /** This attempt's own file; replacements keep the earlier ones. Null on rows from before it was kept. */
  fileKey: string | null;
  fileName: string | null;
  mimeType: string | null;
  email: string;
  phone: string;
  verifiedBy: IdCheckVerifier | null;
  verifiedAt: Date | null;
  createdAt: Date;
};

export const ID_CHECK_MESSAGES: Record<IdCheckReason | 'type_missing' | 'not_verified' | 'under_review', string> = {
  type_missing: 'Select your identification card type before uploading your ID card.',
  reader_not_configured: "We couldn't read your ID card clearly. Upload a sharper scan or photo.",
  unreadable: "We couldn't read your ID card clearly. Upload a sharper scan or photo.",
  reader_unavailable: "We couldn't check your ID card right now. Try again shortly.",
  provider_unavailable: "We couldn't check your ID card right now. Try again shortly.",
  name_mismatch: "The name on your ID card doesn't match the name on your application.",
  registry_mismatch: 'The name registered to this ID number doesn\'t match the name on your application.',
  registry_not_found: "We couldn't find a record for the ID number on your card. Check the ID type you selected and upload a clear copy of the card.",
  registry_unsupported: "We read your ID card and the name matches. This ID type can't be checked automatically, so our team will verify it. You can continue once it's verified.",
  not_verified: "Your ID card hasn't passed verification. Upload it again before you submit.",
  under_review: "Our team is still verifying your ID card. You can submit once it's verified.",
};

export const ID_CHECK_REASON_LABEL: Record<IdCheckReason, string> = {
  reader_not_configured: 'Document reader not configured',
  reader_unavailable: 'Document reader unavailable',
  unreadable: 'ID card unreadable',
  name_mismatch: 'Name on the ID card does not match the application',
  registry_mismatch: 'Name at the registry does not match the application',
  registry_not_found: 'ID number not found at the registry',
  provider_unavailable: 'Verification provider unavailable',
  registry_unsupported: 'No registry checks this ID type',
};

/** Passed, or let through by an admin, for the name and ID type the application still has. */
export function identityCleared(
  check: StoredOwnerOperatorIdCheck | null,
  application: Pick<StoredOnboardingApplication, 'contactFullName' | 'identificationType'>,
): boolean {
  if (!check) return false;
  if (check.outcome !== 'passed' && !check.verifiedAt) return false;
  return (
    check.identificationType === application.identificationType &&
    personNamesMatch(check.applicantName, application.contactFullName)
  );
}

/** The upload-time identity check that stands for this application, if there is one. */
export async function identityCheckAtUpload(
  checks: OwnerOperatorIdCheckRepository | undefined,
  application: Pick<StoredOnboardingApplication, 'id' | 'applicantType' | 'contactFullName' | 'identificationType'>,
): Promise<{ state: 'none' } | { state: 'cleared' | 'not_cleared'; check: StoredOwnerOperatorIdCheck }> {
  if (!checks || application.applicantType !== 'owner_operator') return { state: 'none' };
  const check = await checks.latestForApplication(application.id);
  if (!check) return { state: 'none' };
  return { state: identityCleared(check, application) ? 'cleared' : 'not_cleared', check };
}

/** The upload-time identity check in the engine's vocabulary, for the reviewer's evidence and the decision. */
export function identityResultOf(check: StoredOwnerOperatorIdCheck): KybCheckResult {
  return {
    check: 'identity',
    verdict: 'match',
    reference: check.identificationNumber ?? '',
    summary: check.verifiedAt
      ? `Verified by ${check.verifiedBy?.email ?? 'an admin'} after the ID card upload check ${check.outcome === 'review' ? 'asked for a manual review' : 'failed'}: ${check.summary}`
      : 'Checked when the ID card was uploaded: the card, the application and the registry agree.',
    fields: [],
    provider: check.provider ?? 'none',
    checkedAt: check.verifiedAt ?? check.createdAt,
  };
}

export type IdCheckListFilter = {
  statuses?: string[];
  q?: string;
  from?: Date;
  to?: Date;
};

/** Where an applicant stands on the KYC review list, from their latest attempt. */
export type IdCheckApplicantState = 'failed' | 'manual_review' | 'verified';

export function applicantState(latest: StoredOwnerOperatorIdCheck): IdCheckApplicantState {
  if (latest.verifiedAt || latest.outcome === 'passed') return 'verified';
  return latest.outcome === 'review' ? 'manual_review' : 'failed';
}

/** `rejected` is how the list spells a failed attempt, as it does for partners the registry refused. */
export function applicantMatchesStatuses(state: IdCheckApplicantState, statuses: string[] = []): boolean {
  if (statuses.length === 0) return true;
  if (state === 'failed') return statuses.includes('failed') || statuses.includes('rejected');
  return statuses.includes(state);
}

/** One applicant on the KYC review list: every attempt, newest first. */
export type IdCheckApplicant = { latest: StoredOwnerOperatorIdCheck; attempts: StoredOwnerOperatorIdCheck[] };

export type IdCheckApplicantCounts = Record<IdCheckApplicantState, number>;

export interface OwnerOperatorIdCheckRepository {
  save(check: StoredOwnerOperatorIdCheck): Promise<void>;
  findById(id: string): Promise<StoredOwnerOperatorIdCheck | null>;
  latestForApplication(applicationId: string): Promise<StoredOwnerOperatorIdCheck | null>;
  /** Newest first. */
  attemptsForApplication(applicationId: string): Promise<StoredOwnerOperatorIdCheck[]>;
  /**
   * Applicants with at least one attempt that did not pass, newest latest attempt first.
   * The filter applies to the latest attempt; counts ignore the status filter.
   */
  listApplicants(
    filter: IdCheckListFilter,
    window: number,
  ): Promise<{ items: IdCheckApplicant[]; total: number; counts: IdCheckApplicantCounts }>;
}

export const OWNER_OPERATOR_ID_CHECK_REPOSITORY = Symbol('OWNER_OPERATOR_ID_CHECK_REPOSITORY');

export class IdCheckNotFoundError extends Error {
  constructor() {
    super('ID check not found');
    this.name = 'IdCheckNotFoundError';
  }
}

export type ApplicantIdCheckVerdict = 'passed' | 'failed' | 'unavailable' | 'review' | 'not_run';

/** What the applicant is told about one attempt: verdicts per step and the message, never names or numbers. */
export function applicantIdCheck(check: StoredOwnerOperatorIdCheck) {
  const verdict = (step: IdCheckStep['step']): ApplicantIdCheckVerdict => {
    const found = check.steps.find((entry) => entry.step === step);
    if (!found) return 'not_run';
    return step === 'registry' && check.outcome === 'review' ? 'review' : found.verdict;
  };
  return {
    outcome: check.outcome,
    reason: check.reason,
    message: check.reason ? ID_CHECK_MESSAGES[check.reason] : 'Identity confirmed.',
    steps: { read: verdict('ocr'), name: verdict('name_match'), registry: verdict('registry') },
  };
}

export type ApplicantIdCheck = ReturnType<typeof applicantIdCheck>;

/** The upload refused the ID card; the applicant gets the step verdicts with the message. */
export class IdCheckRefusedError extends OnboardingValidationError {
  constructor(
    message: string,
    readonly idCheck: ApplicantIdCheck,
    /** The reader or registry was down rather than the card being wrong. */
    readonly unavailable: boolean,
  ) {
    super('identification_card', message);
    this.name = 'IdCheckRefusedError';
  }
}
