import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { sweepSafely } from '@shared/observability';
import { type Clock, KYC_CLOCK, systemClock } from '../../application/circuit-breaker';
import { KycVerifications } from '../../application/kyc-verifications';
import {
  KYC_VERIFICATION_REPOSITORY,
  type KycVerificationRepository,
} from '../../domain/verification-repository';

type SweepSummary = { claimed: number; released: number };

/**
 * Runs due verifications and redelivers finished ones.
 *
 * No global lock: the claim is the lock, so several pods work different rows at
 * once and a pod that dies is recovered when its lease expires. Rows are claimed
 * one at a time, because a batch-wide lease expires before the last row starts.
 */
@Injectable()
export class KycVerificationSweep
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(KycVerificationSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private firstRun: NodeJS.Timeout | null = null;
  private running = false;

  private readonly clock: Clock;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(KYC_VERIFICATION_REPOSITORY)
    private readonly repository: KycVerificationRepository,
    @Inject(KycVerifications) private readonly verifications: KycVerifications,
    @Optional() @Inject(KYC_CLOCK) clock?: Clock,
  ) {
    this.clock = clock ?? systemClock;
  }

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const { intervalMs, firstDelayMs } = this.config.kyc.sweep;
    const run = () =>
      sweepSafely(this.logger, 'kyc_verification', () => this.tick());
    this.firstRun = setTimeout(run, firstDelayMs);
    this.timer = setInterval(run, intervalMs);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstRun) clearTimeout(this.firstRun);
  }

  async tick(now?: Date): Promise<SweepSummary> {
    if (this.running) return { claimed: 0, released: 0 };
    this.running = true;

    try {
      const { batchSize, leaseMs } = this.config.kyc.sweep;
      const start = now?.getTime() ?? this.clock.now();
      let claimed = 0;
      let released = 0;

      for (let index = 0; index < batchSize; index += 1) {
        // Each row is leased when it starts, so a slow one cannot expire the next.
        const at = new Date(Math.max(start, this.clock.now()));
        const [row] = await this.repository.claimDue(at, 1, leaseMs);
        if (!row) break;
        claimed += 1;

        try {
          await this.verifications.run(row);
        } catch {
          // One bad row must not stop the batch, and must not be reclaimed
          // within this tick: it comes back after an interval.
          released += 1;
          await this.repository.update(
            row.id,
            {
              leaseUntil: null,
              nextAttemptAt: new Date(at.getTime() + this.config.kyc.sweep.intervalMs),
            },
            at,
            row.leaseUntil ?? at,
          );
        }
      }
      return { claimed, released };
    } finally {
      this.running = false;
    }
  }
}
