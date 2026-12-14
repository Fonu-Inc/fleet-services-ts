import { errorMessage } from '@shared/errors';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import { BUNDLE_ALLOCATION_REPOSITORY, type BundleAllocationRepository } from './bundle-allocation.repository';
import { CARRIER_USAGE_FEEDS, type CarrierUsageFeed } from './carrier-usage-feed';
import { RecordBundleUsageUseCase } from './record-bundle-usage.use-case';

export const CARRIER_USAGE_SYNC_LOCK_ID = 8_246_113_070_061;
const SYNC_INTERVAL_MS = 30 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 90 * 1000;
const NUMBERS_PER_CALL = 100;

/** Pulls per-number bundle usage from each carrier feed onto the active allocations. */
@Injectable()
export class CarrierUsageSyncService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(CarrierUsageSyncService.name);
  private timer: NodeJS.Timeout | null = null;
  private starter: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(BUNDLE_ALLOCATION_REPOSITORY) private readonly allocations: BundleAllocationRepository,
    @Inject(CARRIER_USAGE_FEEDS) private readonly feeds: CarrierUsageFeed[],
    @Inject(RecordBundleUsageUseCase) private readonly recordUsage: RecordBundleUsageUseCase,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm' || this.feeds.length === 0) return;
    const tick = () => sweepSafely(this.logger, 'carrier_usage_sync', () => this.run());
    this.starter = setTimeout(() => {
      void tick();
      this.timer = setInterval(tick, SYNC_INTERVAL_MS);
    }, FIRST_RUN_DELAY_MS);
  }

  onApplicationShutdown(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<number> {
    if (this.config.persistence.backend !== 'mikro-orm') return this.sync(now);
    const orm = await getAuthOrm(this.config.db);
    const result = await runIfLockFree(orm, CARRIER_USAGE_SYNC_LOCK_ID, () => this.sync(now));
    return result.acquired ? result.value : 0;
  }

  private async sync(now: Date): Promise<number> {
    const active = await this.allocations.findActiveForUsage(now);
    let recorded = 0;
    for (const feed of this.feeds) {
      const mine = active.filter((a) => a.carrierId === feed.carrierId);
      for (let i = 0; i < mine.length; i += NUMBERS_PER_CALL) {
        const batch = mine.slice(i, i + NUMBERS_PER_CALL);
        try {
          const readings = await feed.usage(batch.map((a) => a.mobileNumber));
          recorded += await this.recordUsage.execute(batch, readings, now);
        } catch (error) {
          this.logger.warn(`carrier_usage_feed_failed:${feed.carrierId}:${errorMessage(error)}`);
        }
      }
    }
    this.logger.log(`carrier_usage_sync:${JSON.stringify({ active: active.length, recorded })}`);
    return recorded;
  }
}
