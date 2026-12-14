import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { sweepSafely } from '@shared/observability';
import {
  MtnBundleCatalogSyncService,
  type MtnBundleSyncSummary,
} from './mtn-bundle-catalog-sync.service';

const FIRST_RUN_DELAY_MS = 30_000;

/** Refreshes MTN bundle prices on a slow timer; does nothing without `MTN_X_API_KEY`. */
@Injectable()
export class MtnBundleCatalogSweepService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(MtnBundleCatalogSweepService.name);
  private starter: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MtnBundleCatalogSyncService)
    private readonly sync: MtnBundleCatalogSyncService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    if (!this.config.mtn.bundleSyncEnabled) {
      this.logger.log('mtn_bundle_sync:disabled');
      return;
    }
    if (!this.config.mtn.baseUrl.trim()) {
      this.logger.log('mtn_bundle_sync:no_base_url');
      return;
    }
    if (!this.config.mtn.nodeId.trim()) {
      this.logger.log('mtn_bundle_sync:no_node_id');
      return;
    }
    if (!this.config.mtn.apiKey.trim()) {
      this.logger.log('mtn_bundle_sync:no_api_key');
      return;
    }

    const intervalMs = Math.max(
      60_000,
      this.config.mtn.bundleSyncIntervalMinutes * 60_000,
    );
    const tick = () =>
      sweepSafely(this.logger, 'mtn_bundle_sync', () => this.run());
    this.starter = setTimeout(() => {
      void tick();
      this.timer = setInterval(tick, intervalMs);
    }, FIRST_RUN_DELAY_MS);
  }

  onApplicationShutdown(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<MtnBundleSyncSummary | null> {
    if (this.running) return null;
    this.running = true;
    try {
      // The flag stops overlapping ticks in this pod; the sync's advisory lock covers other replicas.
      return await this.sync.syncExclusively(now);
    } finally {
      this.running = false;
    }
  }
}
