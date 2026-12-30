import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  applicantMatchesStatuses,
  newestAttempt,
  reviewApplicantState,
  reviewSubject,
  type KycReviewApplicant,
  type KycReviewCounts,
} from '@auth/onboarding/domain/kyc-review-applicant';
import { InMemoryOnboardingVehicleCheckRepository } from './in-memory-onboarding-vehicle-check.repository';
import {
  type IdCheckListFilter,
  type OwnerOperatorIdCheckRepository,
  type StoredOwnerOperatorIdCheck,
} from '@auth/onboarding/domain/owner-operator-id-check';

@Injectable()
export class InMemoryOwnerOperatorIdCheckRepository implements OwnerOperatorIdCheckRepository {
  private readonly checks = new Map<string, StoredOwnerOperatorIdCheck>();

  constructor(
    @Optional() @Inject(InMemoryOnboardingVehicleCheckRepository)
    private readonly vehicleChecks?: InMemoryOnboardingVehicleCheckRepository,
  ) {}

  async save(check: StoredOwnerOperatorIdCheck): Promise<void> {
    this.checks.set(check.id, structuredClone(check));
  }

  async findById(id: string): Promise<StoredOwnerOperatorIdCheck | null> {
    const check = this.checks.get(id);
    return check ? structuredClone(check) : null;
  }

  async latestForApplication(applicationId: string): Promise<StoredOwnerOperatorIdCheck | null> {
    const latest = this.newestFirst().find((check) => check.applicationId === applicationId);
    return latest ? structuredClone(latest) : null;
  }

  async attemptsForApplication(applicationId: string): Promise<StoredOwnerOperatorIdCheck[]> {
    return this.newestFirst()
      .filter((check) => check.applicationId === applicationId)
      .map((check) => structuredClone(check));
  }

  async listApplicants(filter: IdCheckListFilter, window: number) {
    const q = filter.q?.trim().toLowerCase();
    const byApplication = new Map<string, KycReviewApplicant>();
    const entry = (subject: ReturnType<typeof reviewSubject>, applicantType: KycReviewApplicant['applicantType']) => {
      const key = subject.applicationId ?? `tenant:${subject.tenantId}`;
      const found = byApplication.get(key) ?? { ...subject, applicantType, identity: [], vehicles: [] };
      byApplication.set(key, found);
      return found;
    };
    for (const check of this.newestFirst()) {
      entry({ applicationId: check.applicationId, tenantId: null }, 'owner_operator').identity.push(structuredClone(check));
    }
    for (const check of this.vehicleChecks?.all() ?? []) entry(reviewSubject(check), check.applicantType).vehicles.push(check);
    const applicants = [...byApplication.values()]
      .filter((a) => [...a.identity, ...a.vehicles].some((check) => check.outcome !== 'passed'))
      .filter((a) => !filter.applicantType || a.applicantType === filter.applicantType)
      .filter((a) => !filter.applicationId || a.applicationId === filter.applicationId)
      .filter((a) => {
        const { check } = newestAttempt(a);
        return (
          (!q || [check.applicantName, check.email].some((v) => v.toLowerCase().includes(q))) &&
          (!filter.from || check.createdAt >= filter.from) &&
          (!filter.to || check.createdAt <= filter.to)
        );
      })
      .sort((a, b) => newestAttempt(b).check.createdAt.getTime() - newestAttempt(a).check.createdAt.getTime());
    const counts: KycReviewCounts = { failed: 0, manual_review: 0, verified: 0 };
    for (const applicant of applicants) counts[reviewApplicantState(applicant)] += 1;
    const matching = applicants.filter((a) => applicantMatchesStatuses(reviewApplicantState(a), filter.statuses));
    return { items: matching.slice(0, window), total: matching.length, counts };
  }

  private newestFirst(): StoredOwnerOperatorIdCheck[] {
    return [...this.checks.values()].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
    );
  }
}
