import { personNamesMatch, type KybCheckResult } from '@auth/kyc';
import type { StoredOnboardingApplication } from './onboarding-application.repository';

export const ID_CHECK_REASONS = [
  'reader_not_configured',
  'reader_unavailable',
  'unreadable',
  'name_mismatch',
  'registry_mismatch',
  'registry_not_found',
  'provider_unavailable',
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

/** One owner-operator ID card upload and what the checks made of it. */
export type StoredOwnerOperatorIdCheck = {
  id: string;
  applicationId: string;
  documentId: string;
  applicationReference: string;
  outcome: 'passed' | 'failed';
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
  email: string;
  phone: string;
  verifiedBy: IdCheckVerifier | null;
  verifiedAt: Date | null;
  createdAt: Date;
};

export const ID_CHECK_MESSAGES: Record<IdCheckReason | 'type_missing' | 'not_verified', string> = {
  type_missing: 'Select your identification card type before uploading your ID card.',
  reader_not_configured: "We couldn't read your ID card clearly. Upload a sharper scan or photo.",
  unreadable: "We couldn't read your ID card clearly. Upload a sharper scan or photo.",
  reader_unavailable: "We couldn't check your ID card right now. Try again shortly.",
  provider_unavailable: "We couldn't check your ID card right now. Try again shortly.",
  name_mismatch: "The name on your ID card doesn't match the name on your application.",
  registry_mismatch: 'The name registered to this ID number doesn\'t match the name on your application.',
  registry_not_found: "We couldn't find a record for the ID number on your card. Check the ID type you selected and upload a clear copy of the card.",
  not_verified: "Your ID card hasn't passed verification. Upload it again before you submit.",
};

export const ID_CHECK_REASON_LABEL: Record<IdCheckReason, string> = {
  reader_not_configured: 'Document reader not configured',
  reader_unavailable: 'Document reader unavailable',
  unreadable: 'ID card unreadable',
  name_mismatch: 'Name on the ID card does not match the application',
  registry_mismatch: 'Name at the registry does not match the application',
  registry_not_found: 'ID number not found at the registry',
  provider_unavailable: 'Verification provider unavailable',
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
      ? `Verified by ${check.verifiedBy?.email ?? 'an admin'} after the ID card upload check failed: ${check.summary}`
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

export interface OwnerOperatorIdCheckRepository {
  save(check: StoredOwnerOperatorIdCheck): Promise<void>;
  findById(id: string): Promise<StoredOwnerOperatorIdCheck | null>;
  latestForApplication(applicationId: string): Promise<StoredOwnerOperatorIdCheck | null>;
  /** Failed attempts, newest first; `failed` are the open ones, `verified` the ones an admin let through. */
  listFailures(
    filter: IdCheckListFilter,
    window: number,
  ): Promise<{ items: StoredOwnerOperatorIdCheck[]; total: number; failed: number; verified: number }>;
}

export const OWNER_OPERATOR_ID_CHECK_REPOSITORY = Symbol('OWNER_OPERATOR_ID_CHECK_REPOSITORY');

export class IdCheckNotFoundError extends Error {
  constructor() {
    super('ID check not found');
    this.name = 'IdCheckNotFoundError';
  }
}
