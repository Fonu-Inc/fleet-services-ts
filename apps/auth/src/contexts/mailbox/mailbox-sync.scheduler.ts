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
import {
  MAIL_CREDENTIALS_REPOSITORY,
  type MailCredentialsRepository,
} from '../../mail-credentials.repository';
import { SyncMailboxUseCase } from './sync-mailbox.use-case';

export const MAILBOX_SYNC_LOCK_ID = 8_246_113_070_031;

type SyncSummary = { tenants: number; failed: number };
const EMPTY_SYNC: SyncSummary = { tenants: 0, failed: 0 };

/** Polls every connected mailbox on a timer; the only piece that assumes where the sync runs. */
@Injectable()
export class MailboxSyncScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(MailboxSyncScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(MAIL_CREDENTIALS_REPOSITORY)
    private readonly credentials: MailCredentialsRepository,
    @Inject(SyncMailboxUseCase) private readonly syncMailbox: SyncMailboxUseCase,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.mailbox.syncEnabled) {
      this.logger.log('mailbox_sync_disabled');
      return;
    }

    this.timer = setInterval(() => {
      sweepSafely(this.logger, 'mailbox_sync', () => this.run());
    }, this.config.mailbox.syncIntervalSeconds * 1000);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(): Promise<SyncSummary> {
    // Two overlapping syncs would read the same cursor and store messages twice.
    if (this.running) {
      this.logger.warn('mailbox_sync_still_running');
      return EMPTY_SYNC;
    }

    this.running = true;
    try {
      return await this.exclusively(() => this.syncAll());
    } finally {
      this.running = false;
    }
  }

  /** The same guard across replicas: only one pod syncs per tick. */
  private async exclusively(task: () => Promise<SyncSummary>): Promise<SyncSummary> {
    if (this.config.persistence.backend !== 'mikro-orm') return task();
    const orm = await getAuthOrm(this.config.db);
    const result = await runIfLockFree(orm, MAILBOX_SYNC_LOCK_ID, task);
    return result.acquired ? result.value : EMPTY_SYNC;
  }

  private async syncAll(): Promise<SyncSummary> {
    const tenantIds = await this.credentials.listConnectedTenantIds();
    let failed = 0;

    for (const tenantId of tenantIds) {
      try {
        const summary = await this.syncMailbox.syncAllFolders(tenantId);
        if (summary.failed.length > 0) failed += 1;
      } catch (error) {
        failed += 1;
        // One tenant's broken mailbox must not stop everyone else's sync.
        this.logger.warn(
          `mailbox_sync_failed:${tenantId}:${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }

    return { tenants: tenantIds.length, failed };
  }
}
