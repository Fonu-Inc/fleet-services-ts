import type {
  KybCheckResult,
  KybVerificationCheck,
} from '@auth/kyc';
import type { OnboardingApplicantType } from './onboarding-application.repository';

export const AUTOMATED_OUTCOMES = [
  'approve',
  'reject',
  'manual_review',
] as const;
export type AutomatedOutcome = (typeof AUTOMATED_OUTCOMES)[number];

export type AutomatedDecision = {
  outcome: AutomatedOutcome;
  /** Written into the decision reason, so it has to read as an answer. */
  reason: string;
};

/** What each applicant type must clear before a machine may approve it; enterprises also face CAC and FIRS. */
export const REQUIRED_CHECKS_BY_APPLICANT_TYPE: Record<
  OnboardingApplicantType,
  readonly KybVerificationCheck[]
> = {
  enterprise: [
    'cac_registration',
    'tax_identification',
    'vehicle_registration',
  ],
  owner_operator: ['identity', 'vehicle_registration'],
};

/**
 * Decides an application from the registry answers alone: a contradiction rejects, an
 * `unavailable` check goes to a person, and only checks that actually passed can approve.
 */
export function decideAutomatically(
  applicantType: OnboardingApplicantType,
  results: KybCheckResult[],
  /** Where a document plainly contradicts what was typed. OCR is not reliable enough to reject on, so these only hold an approval back. */
  documentContradictions: string[] = [],
): AutomatedDecision {
  const contradicted = results.filter(
    (result) => result.verdict === 'mismatch' || result.verdict === 'not_found',
  );
  if (contradicted.length > 0) {
    return {
      outcome: 'reject',
      reason: contradicted
        .map((result) => `${describeCheck(result)}: ${result.summary}`)
        .join(' '),
    };
  }

  const unavailable = results.filter(
    (result) => result.verdict === 'unavailable',
  );
  if (unavailable.length > 0) {
    return {
      outcome: 'manual_review',
      reason: `Could not check ${unavailable
        .map(describeCheck)
        .join(', ')}.`,
    };
  }

  const answered = new Set(results.map((result) => result.check));
  const missing = REQUIRED_CHECKS_BY_APPLICANT_TYPE[applicantType].filter(
    (check) => !answered.has(check),
  );
  if (missing.length > 0) {
    return {
      outcome: 'manual_review',
      reason: `Nothing was checked for ${missing.map(checkLabel).join(', ')}.`,
    };
  }

  if (documentContradictions.length > 0) {
    return {
      outcome: 'manual_review',
      reason: `The registries matched, but the documents disagree: ${documentContradictions.join('; ')}.`,
    };
  }

  return {
    outcome: 'approve',
    reason: `Every required check matched: ${[...answered]
      .map(checkLabel)
      .join(', ')}.`,
  };
}

// Plates name which vehicle an answer is about; other references are ID numbers kept out of applicant-visible reasons.
function describeCheck(result: KybCheckResult): string {
  return result.check === 'vehicle_registration'
    ? `${checkLabel(result.check)} (${result.reference})`
    : checkLabel(result.check);
}

function checkLabel(check: KybVerificationCheck): string {
  switch (check) {
    case 'cac_registration':
      return 'CAC registration';
    case 'tax_identification':
      return 'tax identification';
    case 'identity':
      return 'identity';
    case 'vehicle_registration':
      return 'vehicle registration';
  }
}
