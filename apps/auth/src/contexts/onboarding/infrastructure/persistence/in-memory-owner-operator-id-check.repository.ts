import { Injectable } from '@nestjs/common';
import type {
  IdCheckListFilter,
  OwnerOperatorIdCheckRepository,
  StoredOwnerOperatorIdCheck,
} from '@auth/onboarding/domain/owner-operator-id-check';

export function idCheckMatchesStatuses(check: StoredOwnerOperatorIdCheck, statuses: string[] = []): boolean {
  if (statuses.length === 0) return true;
  return check.verifiedAt
    ? statuses.includes('verified')
    : statuses.includes('failed') || statuses.includes('rejected');
}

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

  async listFailures(filter: IdCheckListFilter, window: number) {
    const q = filter.q?.trim().toLowerCase();
    const failures = this.newestFirst().filter(
      (check) =>
        check.outcome === 'failed' &&
        (!q || [check.applicantName, check.email].some((v) => v.toLowerCase().includes(q))) &&
        (!filter.from || check.createdAt >= filter.from) &&
        (!filter.to || check.createdAt <= filter.to),
    );
    const matching = failures.filter((check) => idCheckMatchesStatuses(check, filter.statuses));
    return {
      items: matching.slice(0, window).map((check) => structuredClone(check)),
      total: matching.length,
      failed: failures.filter((check) => !check.verifiedAt).length,
      verified: failures.filter((check) => check.verifiedAt).length,
    };
  }

  private newestFirst(): StoredOwnerOperatorIdCheck[] {
    return [...this.checks.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
}
