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
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { TrackerConnectionsService } from '../../application/services/tracker-connections.service';
import { NotifyCustomerDeviceLiveUseCase } from '../../application/use-cases/notify-customer-device-live.use-case';

const LOCK_ID = 8_246_113_070_122;
const INTERVAL_MS = 5 * 60_000;

/** Re-sends tracker moves, raises "not moved" alerts, reads APN replies, and retries live notices that never went out. */
@Injectable()
export class InstallationFollowUpSweep implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(InstallationFollowUpSweep.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(TrackerConnectionsService) private readonly connections: TrackerConnectionsService,
    @Inject(NotifyCustomerDeviceLiveUseCase) private readonly live: NotifyCustomerDeviceLiveUseCase,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const tick = () => sweepSafely(this.logger, 'installation_follow_up', () => this.run());
    this.timer = setInterval(tick, INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    await runIfLockFree(orm, LOCK_ID, async () => {
      await this.connections.sweep(now);
      await this.live.retryMissing(now);
    });
  }
}
