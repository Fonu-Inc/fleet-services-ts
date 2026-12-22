import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { sweepSafely } from '@shared/observability';
import { PLATFORM_USAGE_REPOSITORY, type PlatformUsageRepository } from '../../../platform-usage-events';
import { PLATFORM_USAGE_QUERY, type PlatformUsageQuery } from '../domain/platform-usage-query';
import { endOfLagosMonth, previousLagosMonth } from '../domain/lagos-month';

const TICK_MS = 60 * 60_000;

/** Writes last month's stored bytes per tenant. One row per tenant and month, so later ticks and other replicas add nothing. */
@Injectable()
export class StorageUsageSnapshotService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(StorageUsageSnapshotService.name);
  private timer: NodeJS.Timeout | null = null;
  private doneMonth: string | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(PLATFORM_USAGE_QUERY) private readonly query: PlatformUsageQuery,
    @Inject(PLATFORM_USAGE_REPOSITORY) private readonly usage: PlatformUsageRepository,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    this.timer = setInterval(() => sweepSafely(this.logger, 'storage_usage_snapshot', () => this.run()), TICK_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<number> {
    const month = previousLagosMonth(now);
    if (this.doneMonth === month) return 0;
    let written = 0;
    for (const { tenantId, bytes } of await this.query.storedBytesByTenant()) {
      const { created } = await this.usage.append({
        occurredAt: endOfLagosMonth(month),
        kind: 'storage',
        purpose: 'monthly_snapshot',
        tenantId,
        subjectType: null,
        subjectId: null,
        provider: this.config.objectStorage.provider,
        providerReference: null,
        units: bytes,
        unitName: 'bytes_stored',
        outcome: null,
        isRetry: false,
        sourceId: `storage-snapshot:${tenantId}:${month}`,
        actorType: 'job',
        actorId: 'storage-monthly-snapshot',
        details: { month, takenAt: now.toISOString() },
      });
      if (created) written += 1;
    }
    this.doneMonth = month;
    if (written > 0) this.logger.log(`storage_usage_snapshot:${month}:${written}`);
    return written;
  }
}
