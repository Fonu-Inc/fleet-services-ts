import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { errorMessage } from '@shared/errors';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { INSTALLATION_FLEET, type InstallationFleet } from '../../domain/ports/installation-fleet.port';

const LOCK_ID = 8_246_113_070_012;
const INTERVAL_MS = 60_000;
const BATCH_SIZE = 25;

type BoundDevice = { tenant_id: string; device_id: string; assignment_id: string };

/** Recovers already-started jobs independently of the installer UI. */
@Injectable()
export class InstallationVerificationSweep implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(InstallationVerificationSweep.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(INSTALLATION_FLEET) private readonly fleet: InstallationFleet,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const tick = () => sweepSafely(this.logger, 'installation_verification', () => this.run());
    void tick();
    this.timer = setInterval(tick, INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const orm = await getAuthOrm(this.config.db);
      await runIfLockFree(orm, LOCK_ID, () =>
        this.reconcile((cursor) =>
          orm.em.getConnection().execute<BoundDevice[]>(`
            select o.tenant_id, a.fleet_device_id as device_id, a.id as assignment_id
              from installation_device_assignments a
              join installation_orders o on o.id = a.order_id
             where o.status = 'in_progress' and a.fleet_device_id is not null
               and a.id > ?
             order by a.id
             limit ?
          `, [cursor, BATCH_SIZE]),
        ),
      );
    } finally {
      this.running = false;
    }
  }

  async reconcile(readPage: (cursor: string) => Promise<BoundDevice[]>): Promise<void> {
    let cursor = '';
    let rows: BoundDevice[];
    do {
      rows = await readPage(cursor);
      const byTenant = new Map<string, Set<string>>();
      for (const row of rows) {
        const ids = byTenant.get(row.tenant_id) ?? new Set<string>();
        ids.add(row.device_id);
        byTenant.set(row.tenant_id, ids);
      }
      for (const [tenant, ids] of byTenant) {
        // Keep requests small so provisioning cannot block the whole pass.
        for (const id of ids) {
          await this.fleet.beginVerification(tenant, [id], true)
            .catch((error) => this.logger.warn(`installation_verification_retry_failed:${id}:${errorMessage(error)}`));
        }
      }
      if (rows.length) cursor = rows[rows.length - 1].assignment_id;
    } while (rows.length === BATCH_SIZE);
  }
}
