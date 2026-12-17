import { KycGate } from '../../../../kyc-gate';
import { orFallback } from '@shared/errors';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { runSweepLocked } from './sweep-lock';
import { sweepSafely } from '@shared/observability';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { KycVerifications } from '@auth/kyc';
import {
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  identityCheckAtUpload,
  type OwnerOperatorIdCheckRepository,
} from '@auth/onboarding/domain/owner-operator-id-check';
import {
  VEHICLE_CHECK_REPOSITORY,
  vehicleChecksAtUpload,
  type VehicleCheckRepository,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
import { onboardingVerificationRequest } from '../../application/kyc-request';

const SWEEP_INTERVAL_MS = 60_000;
const FIRST_SWEEP_DELAY_MS = 30_000;
// Long enough that a submit in progress is not started twice.
const START_GRACE_MS = 60_000;
const BATCH_SIZE = 50;
export const ONBOARDING_VERIFICATION_SWEEP_LOCK_ID = 8_246_113_070_026;

type SweepSummary = { started: number };
const EMPTY_SWEEP: SweepSummary = { started: 0 };

/** Starts the verification for an application whose submit could not, idempotently, so the submit and this sweep never open two. */
@Injectable()
export class OnboardingVerificationSweepService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OnboardingVerificationSweepService.name);
  private timer: NodeJS.Timeout | null = null;
  private firstRun: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(KycVerifications) private readonly verifications: KycVerifications,
    @Optional()
    @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY)
    private readonly idChecks?: OwnerOperatorIdCheckRepository,
    @Optional()
    @Inject(VEHICLE_CHECK_REPOSITORY)
    private readonly vehicleChecks?: VehicleCheckRepository,
    @Optional() @Inject(KycGate) private readonly kycGate?: KycGate,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const run = () =>
      sweepSafely(this.logger, 'onboarding_verification', () => this.run());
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
      return await runSweepLocked(this.config, ONBOARDING_VERIFICATION_SWEEP_LOCK_ID, EMPTY_SWEEP, () => this.sweep(now));
    } finally {
      this.running = false;
    }
  }

  private async sweep(now: Date): Promise<SweepSummary> {
    const waiting = await this.applications.findSubmittedBefore(
      new Date(now.getTime() - START_GRACE_MS),
      BATCH_SIZE,
    );

    let started = 0;
    for (const application of waiting) {
      // KYC switched off and unavailable for this type: nothing starts. Under pass the engine approves what this starts.
      if (this.kycGate && (await this.kycGate.mode(application.applicantType)) === 'unavailable') continue;
      if (await this.startOne(application)) started += 1;
    }
    if (started > 0) this.logger.log(`onboarding_verification_sweep:started=${started}`);
    return { started };
  }

  // Retried next tick; a start is idempotent on the application.
  private startOne(application: StoredOnboardingApplication): Promise<boolean> {
    return orFallback(() => this.start(application), false, (error) =>
      this.logger.warn(
        `onboarding_verification_start_failed:${application.reference}:${error instanceof Error ? error.name : 'unknown'}`,
      ),
    );
  }

  private async start(application: StoredOnboardingApplication): Promise<boolean> {
    const existing = await this.verifications.latestForSubject(
      'onboarding_application',
      application.id,
    );
    // A finished row from before a resubmission is the old answer, not a start for this one.
    if (
      existing &&
      (existing.finalStateSavedAt === null ||
        !application.submittedAt ||
        existing.createdAt >= application.submittedAt)
    ) {
      return false;
    }

    const [documents, vehicles, idCheck] = await Promise.all([
      this.applications.findDocumentsByApplicationId(application.id),
      this.applications.findVehiclesByApplicationId(application.id),
      identityCheckAtUpload(this.idChecks, application),
    ]);
    const vehicleChecks = await vehicleChecksAtUpload(this.vehicleChecks, application, vehicles);
    const cleared = new Set(vehicleChecks.filter((entry) => entry.state === 'cleared').map((entry) => entry.vehicleId));
    const verification = await this.verifications.start(
      onboardingVerificationRequest(application, documents, vehicles, idCheck.state === 'cleared', cleared),
    );
    this.verifications.kick(verification.id);
    return true;
  }
}
