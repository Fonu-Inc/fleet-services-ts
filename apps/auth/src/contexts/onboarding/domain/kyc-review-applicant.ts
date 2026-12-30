import type { OnboardingApplicantType } from './onboarding-application.repository';
import type { StoredOwnerOperatorIdCheck } from './owner-operator-id-check';
import type { StoredVehicleCheck } from './onboarding-vehicle-check';

/** Where an applicant, or one of their checks, stands on the KYC review list. */
export type KycReviewState = 'failed' | 'manual_review' | 'verified';

export function checkState(check: { outcome: string; verifiedAt: Date | null }): KycReviewState {
  if (check.verifiedAt || check.outcome === 'passed') return 'verified';
  return check.outcome === 'review' ? 'manual_review' : 'failed';
}

/** One applicant on the KYC review list: every ID card and vehicle licence attempt, newest first. */
export type KycReviewApplicant = {
  /** Null for a tenant with no onboarding application, whose papers are grouped by tenant. */
  applicationId: string | null;
  tenantId: string | null;
  applicantType: OnboardingApplicantType;
  identity: StoredOwnerOperatorIdCheck[];
  vehicles: StoredVehicleCheck[];
};

export type KycReviewHead =
  | { kind: 'identity'; check: StoredOwnerOperatorIdCheck }
  | { kind: 'vehicle'; check: StoredVehicleCheck };

/** The attempt that stands for each check: the ID card's latest and each vehicle paper's latest. */
export function reviewHeads(applicant: KycReviewApplicant): KycReviewHead[] {
  const heads: KycReviewHead[] = [];
  if (applicant.identity[0]) heads.push({ kind: 'identity', check: applicant.identity[0] });
  const seen = new Set<string>();
  for (const check of applicant.vehicles) {
    const key = `${check.vehicleId}:${check.documentType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    heads.push({ kind: 'vehicle', check });
  }
  return heads;
}

/** Failed if any check's latest attempt failed, in review if any waits on an admin, verified otherwise. */
export function reviewApplicantState(applicant: KycReviewApplicant): KycReviewState {
  const states = reviewHeads(applicant).map(({ check }) => checkState(check));
  if (states.includes('failed')) return 'failed';
  if (states.includes('manual_review')) return 'manual_review';
  return 'verified';
}

/** The newest attempt of any kind: whose name, contact and time the row shows. */
export function newestAttempt(applicant: KycReviewApplicant): KycReviewHead {
  const identity = applicant.identity[0];
  const vehicle = applicant.vehicles[0];
  if (identity && (!vehicle || identity.createdAt >= vehicle.createdAt)) return { kind: 'identity', check: identity };
  return { kind: 'vehicle', check: vehicle! };
}

/** The head the row's reason and steps describe: the newest one still open, else the newest. */
export function leadingHead(applicant: KycReviewApplicant): KycReviewHead {
  const heads = reviewHeads(applicant).sort((a, b) => b.check.createdAt.getTime() - a.check.createdAt.getTime());
  return (
    heads.find(({ check }) => checkState(check) === 'failed') ??
    heads.find(({ check }) => checkState(check) === 'manual_review') ??
    newestAttempt(applicant)
  );
}

/** `rejected` is how the list spells a failed attempt, as it does for partners the registry refused. */
export function applicantMatchesStatuses(state: KycReviewState, statuses: string[] = []): boolean {
  if (statuses.length === 0) return true;
  if (state === 'failed') return statuses.includes('failed') || statuses.includes('rejected');
  return statuses.includes(state);
}

export type KycReviewCounts = Record<KycReviewState, number>;

/** What the review list groups a check under: its application, or its tenant when there is none. */
export function reviewSubject(check: Pick<StoredVehicleCheck, 'applicationId' | 'tenantId'>): { applicationId: string | null; tenantId: string | null } {
  return check.applicationId ? { applicationId: check.applicationId, tenantId: null } : { applicationId: null, tenantId: check.tenantId ?? null };
}
