import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  FINAL_USAGE_OUTCOMES,
  type PlatformUsageEvent,
  type PlatformUsageKind,
  type PlatformUsageRepository,
} from './platform-usage-events';

export type StoredPlatformUsageEvent = PlatformUsageEvent & { id: string; licencePeriodId: string | null };

@Injectable()
export class InMemoryPlatformUsageRepository implements PlatformUsageRepository {
  readonly events: StoredPlatformUsageEvent[] = [];

  async append(event: PlatformUsageEvent): Promise<void> {
    if (this.events.some((stored) => stored.sourceId === event.sourceId)) return;
    const earlier = event.subjectId !== null && this.events.some((stored) =>
      stored.kind === event.kind && stored.purpose === event.purpose &&
      stored.subjectType === event.subjectType && stored.subjectId === event.subjectId &&
      stored.occurredAt.getTime() < event.occurredAt.getTime());
    this.events.push({ ...event, isRetry: event.isRetry || earlier, id: randomUUID(), licencePeriodId: null });
  }

  async recordOutcome(kind: PlatformUsageKind, provider: string, providerReference: string, outcome: string): Promise<boolean> {
    const final: readonly string[] = FINAL_USAGE_OUTCOMES;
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
