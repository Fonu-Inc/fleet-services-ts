import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { SIM_REPOSITORY, type SimRepository } from '../../domain/sim.repository';
import {
  SIM_CHANGED_EVENT_PUBLISHER,
  type SimChangedEventPublisher,
  emitSimChanged,
} from '../../domain/sim-changed-event.publisher';

const FIRST_RUN_DELAY_MS = 60 * 1000;
const RESYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RESYNC_LOCK_ID = 8_246_113_070_003;
const PAGE_SIZE = 500;

/**
 * Re-announces every SIM fitted to a device once a day, so the tracking service's SIM cache
 * picks up links made before it listened and never outlives its expiry while the SIM is fitted.
 */
@Injectable()
export class SimCacheResyncService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SimCacheResyncService.name);
  private timers: NodeJS.Timeout[] = [];
  private running = false;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(SIM_REPOSITORY) private readonly sims: SimRepository,
    @Inject(SIM_CHANGED_EVENT_PUBLISHER) private readonly simEvents: SimChangedEventPublisher,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const tick = () => sweepSafely(this.logger, 'sim_cache_resync', () => this.run());
    this.timers.push(setTimeout(tick, FIRST_RUN_DELAY_MS), setInterval(tick, RESYNC_INTERVAL_MS));
  }

  onApplicationShutdown(): void {
    for (const timer of this.timers) clearTimeout(timer);
  }

  async run(): Promise<{ published: number }> {
    if (this.running) return { published: 0 };
    this.running = true;
    try {
      if (this.config.persistence.backend !== 'mikro-orm') return await this.resync();
      const orm = await getAuthOrm(this.config.db);
      const result = await runIfLockFree(orm, RESYNC_LOCK_ID, () => this.resync());
      return result.acquired ? result.value : { published: 0 };
    } finally {
      this.running = false;
    }
  }

  private async resync(): Promise<{ published: number }> {
    let published = 0;
    let afterId: string | null = null;
    for (;;) {
      const page = await this.sims.findLinkedPage(afterId, PAGE_SIZE);
      for (const sim of page) {
        await emitSimChanged(this.simEvents, sim, 'updated');
        published += 1;
      }
      if (page.length < PAGE_SIZE) return { published };
      afterId = page[page.length - 1].id;
    }
  }
}
