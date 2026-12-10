import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { runIfLockFree, tableExists } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { SIM_USAGE_REPOSITORY, type SimUsageRepository } from '../../domain/sim-usage.repository';

export const SIM_DEVICE_ACTIVITY_SYNC_LOCK_ID = 8_246_113_070_115;
const SYNC_INTERVAL_MS = 5 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 2 * 60 * 1000;

/** A SIM is active when the tracker it sits in reports, so its last activity follows the device's last report. */
@Injectable()
export class SimDeviceActivitySyncService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SimDeviceActivitySyncService.name);
  private timer: NodeJS.Timeout | null = null;
  private starter: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(SIM_USAGE_REPOSITORY) private readonly usage: SimUsageRepository,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const tick = () => sweepSafely(this.logger, 'sim_device_activity_sync', () => this.run());
    this.starter = setTimeout(() => {
      void tick();
      this.timer = setInterval(tick, SYNC_INTERVAL_MS);
    }, FIRST_RUN_DELAY_MS);
  }

  onApplicationShutdown(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  async run(): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    if (!(await tableExists(orm.em.getConnection(), 'fleet_devices'))) return;
    await runIfLockFree(orm, SIM_DEVICE_ACTIVITY_SYNC_LOCK_ID, async () => {
      const moved = await this.usage.syncActivityFromDevices();
      if (moved) this.logger.log(`sim_device_activity_synced count=${moved}`);
    });
  }
}
