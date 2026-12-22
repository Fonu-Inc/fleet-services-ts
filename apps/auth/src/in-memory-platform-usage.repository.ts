import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  FINAL_USAGE_OUTCOMES,
  RETRY_BY_SUBJECT,
  type PlatformUsageEvent,
  type PlatformUsageKind,
  type PlatformUsageRepository,
} from './platform-usage-events';

export type StoredPlatformUsageEvent = PlatformUsageEvent & { id: string; licencePeriodId: string | null };

@Injectable()
export class InMemoryPlatformUsageRepository implements PlatformUsageRepository {
  readonly events: StoredPlatformUsageEvent[] = [];

  async append(event: PlatformUsageEvent): Promise<{ id: string; created: boolean }> {
    const existing = this.events.find((stored) => stored.sourceId === event.sourceId);
    if (existing) return { id: existing.id, created: false };
    const earlier = RETRY_BY_SUBJECT.includes(event.kind) && event.subjectId !== null && this.events.some((stored) =>
      stored.kind === event.kind && stored.purpose === event.purpose &&
      stored.subjectType === event.subjectType && stored.subjectId === event.subjectId &&
      stored.occurredAt.getTime() < event.occurredAt.getTime());
    const id = randomUUID();
    this.events.push({ ...event, isRetry: event.isRetry || earlier, id, licencePeriodId: null });
    return { id, created: true };
  }

  async recordOutcome(kind: PlatformUsageKind, provider: string, providerReference: string, outcome: string): Promise<boolean> {
    const final: readonly (string | null)[] = FINAL_USAGE_OUTCOMES;
    let updated = false;
    for (const event of this.events) {
      if (event.kind !== kind || event.provider !== provider || event.providerReference !== providerReference) continue;
      if (final.includes(event.outcome) || event.outcome === outcome) continue;
      event.outcome = outcome;
      updated = true;
    }
    return updated;
  }
}
