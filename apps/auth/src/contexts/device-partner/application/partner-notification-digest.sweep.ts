import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { errorMessage, orFallback } from '@shared/errors';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { PartnerAccountUseCases } from './partner-account.use-cases';

export const PARTNER_DIGEST_SWEEP_LOCK_ID = 8_246_113_070_091;
const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 90 * 1000;

/** Every 15 minutes, emails each active partner with email on the notifications that arrived since the last one. */
@Injectable()
export class PartnerNotificationDigestSweep implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PartnerNotificationDigestSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private starter: NodeJS.Timeout | null = null;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(PartnerAccountUseCases) private readonly account: PartnerAccountUseCases,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const tick = () => sweepSafely(this.logger, 'partner_digest', () => this.run());
    this.starter = setTimeout(() => {
      void tick();
      this.timer = setInterval(tick, SWEEP_INTERVAL_MS);
    }, FIRST_RUN_DELAY_MS);
  }

  onApplicationShutdown(): void {
    if (this.starter) clearTimeout(this.starter);
    if (this.timer) clearInterval(this.timer);
  }

  async run(now: Date = new Date()): Promise<number> {
    const orm = await getAuthOrm(this.config.db);
    const result = await runIfLockFree(orm, PARTNER_DIGEST_SWEEP_LOCK_ID, () => this.sendAll(now));
    return result.acquired ? result.value : 0;
  }

  private async sendAll(now: Date): Promise<number> {
    let sent = 0;
    for (const partner of await this.repo.activePartners()) {
      sent += await orFallback(() => this.account.sendDigest(partner, now), 0, (error) =>
        this.logger.warn(`partner_digest_failed:${partner.id}:${errorMessage(error)}`),
      );
    }
    this.logger.log(`partner_digest_sweep:${JSON.stringify({ sent })}`);
    return sent;
  }
}
