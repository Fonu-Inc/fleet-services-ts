import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import { KycGate } from '../../../kyc-gate';
import { AppConfigService } from '@shared/config';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { KycVerifications, isFinalState } from '@auth/kyc';
import { orFallback } from '@shared/errors';
import { errorClass, type StoredKyc } from '../domain/kyc';
import { kycVerificationRequestOf } from '../application/kyc-verification-request';
import { DevicePartnerRepository } from './device-partner.repository';

const SWEEP_INTERVAL_MS = 60_000;
const FIRST_SWEEP_DELAY_MS = 30_000;
// Long enough that a submit still starting its verification is not started twice.
const START_GRACE_MS = 60_000;
// Oldest first. A record whose verification is still running is skipped but counted, so a backlog
// of more than this many can hold the rest back until those finish (the retry schedule is about 30 minutes).
const BATCH_SIZE = 50;
export const DEVICE_PARTNER_KYC_SWEEP_LOCK_ID = 8_246_113_070_052;

type SweepSummary = { started: number };
const EMPTY_SWEEP: SweepSummary = { started: 0 };

/**
 * Starts the verification for a partner or installer KYC left `verifying` with none running.
 *
 * Submit survives a failed start on purpose; without this the record would
 * sit verifying forever. A live verification, or a finished one the engine has
 * not handed over yet, is left alone: the engine still owns that answer.
 */
@Injectable()
export class DevicePartnerKycSweep implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DevicePartnerKycSweep.name);
  private timer: NodeJS.Timeout | null = null;
  private firstRun: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(KycVerifications) private readonly verifications: KycVerifications,
    @Optional() @Inject(KycGate) private readonly kycGate?: KycGate,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const run = () => sweepSafely(this.logger, 'device_partner_kyc', () => this.run());
    this.firstRun = setTimeout(run, FIRST_SWEEP_DELAY_MS);
    this.timer = setInterval(run, SWEEP_INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstRun) clearTimeout(this.firstRun);
  }

  async run(now: Date = new Date()): Promise<SweepSummary> {
    if (this.running) return EMPTY_SWEEP;
    this.running = true;
    try {
      return await this.exclusively(() => this.sweep(now));
    } finally {
      this.running = false;
    }
  }

  private async exclusively(task: () => Promise<SweepSummary>): Promise<SweepSummary> {
    if (this.config.persistence.backend !== 'mikro-orm') return task();
    const orm = await getAuthOrm(this.config.db);
    const result = await runIfLockFree(orm, DEVICE_PARTNER_KYC_SWEEP_LOCK_ID, task);
    return result.acquired ? result.value : EMPTY_SWEEP;
  }

  private async sweep(now: Date): Promise<SweepSummary> {
    // Checks switched off: nothing is ever started, so nothing is stuck.
    if (!this.config.kyc.devicePartnerChecksEnabled) return EMPTY_SWEEP;
    if (this.kycGate && (await this.kycGate.mode('device_partners')) !== 'checks') return EMPTY_SWEEP;

    const waiting = await this.repo.kycAwaitingVerification(
      new Date(now.getTime() - START_GRACE_MS),
      BATCH_SIZE,
    );
    let started = 0;
    for (const record of waiting) {
      if (await this.startOne(record)) started += 1;
    }
    if (started > 0) this.logger.log(`device_partner_kyc_sweep:started=${started}`);
    return { started };
  }

  // A failure is retried next tick; start is idempotent on the subject.
  private startOne(record: StoredKyc): Promise<boolean> {
    return orFallback(() => this.start(record), false, (error) =>
      this.logger.warn(`device_partner_kyc_start_failed:${record.subjectType}:${record.subjectId}:${errorClass(error)}`),
    );
  }

  private async start(record: StoredKyc): Promise<boolean> {
    const latest = await this.verifications.latestForSubject(record.subjectType, record.subjectId);
    // Running, or finished and still to be handed over: the engine has it.
    if (latest && (!isFinalState(latest.state) || latest.deliveredAt === null)) return false;

    const asked = kycVerificationRequestOf(record);
    // A type no registry checks never got a verification; it is already with a person.
    if ('review' in asked) return false;

    const verification = await this.verifications.start(asked.request);
    this.verifications.kick(verification.id);
    return true;
  }
}
