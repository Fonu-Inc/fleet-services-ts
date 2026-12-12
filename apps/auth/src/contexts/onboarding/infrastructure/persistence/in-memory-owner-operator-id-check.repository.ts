import { Injectable } from '@nestjs/common';
import {
  applicantMatchesStatuses,
  applicantState,
  type IdCheckApplicant,
  type IdCheckApplicantCounts,
  type IdCheckListFilter,
  type OwnerOperatorIdCheckRepository,
  type StoredOwnerOperatorIdCheck,
} from '@auth/onboarding/domain/owner-operator-id-check';

@Injectable()
export class InMemoryOwnerOperatorIdCheckRepository implements OwnerOperatorIdCheckRepository {
  private readonly checks = new Map<string, StoredOwnerOperatorIdCheck>();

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
    const byApplication = new Map<string, StoredOwnerOperatorIdCheck[]>();
    for (const check of this.newestFirst()) {
      const attempts = byApplication.get(check.applicationId) ?? [];
      attempts.push(structuredClone(check));
      byApplication.set(check.applicationId, attempts);
    }
    const applicants: IdCheckApplicant[] = [...byApplication.values()]
      .filter((attempts) => attempts.some((check) => check.outcome !== 'passed'))
      .map((attempts) => ({ latest: attempts[0], attempts }))
      .filter(
        ({ latest }) =>
          (!q || [latest.applicantName, latest.email].some((v) => v.toLowerCase().includes(q))) &&
          (!filter.from || latest.createdAt >= filter.from) &&
          (!filter.to || latest.createdAt <= filter.to),
      );
    const counts: IdCheckApplicantCounts = { failed: 0, manual_review: 0, verified: 0 };
    for (const { latest } of applicants) counts[applicantState(latest)] += 1;
    const matching = applicants.filter(({ latest }) => applicantMatchesStatuses(applicantState(latest), filter.statuses));
    return { items: matching.slice(0, window), total: matching.length, counts };
  }

  private newestFirst(): StoredOwnerOperatorIdCheck[] {
    return [...this.checks.values()].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
    );
  }
}
