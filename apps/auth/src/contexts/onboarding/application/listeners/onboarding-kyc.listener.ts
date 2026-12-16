import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { attempt, orFallback } from '@shared/errors';
import { ActivityLogService } from '../../../../activity-log.service';
import {
  KycResultListeners,
  type KybCheckResult,
  type KycResultListener,
  type KycStoredCheckResult,
  type KycVerification,
  normalizePlate,
} from '@auth/kyc';
import { KycGate } from '../../../../kyc-gate';
import { decideAutomatically } from '@auth/onboarding/domain/automated-decision';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  VERIFICATION_RESULT_REPOSITORY,
  type StoredVerificationResult,
  type VerificationResultRepository,
} from '@auth/onboarding/domain/verification-result.repository';
import {
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  identityCheckAtUpload,
  identityResultOf,
  type OwnerOperatorIdCheckRepository,
} from '@auth/onboarding/domain/owner-operator-id-check';
import {
  VEHICLE_CHECK_REPOSITORY,
  vehicleChecksAtUpload,
  vehicleResultOf,
  type VehicleCheckRepository,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
import {
  ApproveOnboardingApplicationUseCase,
  RejectOnboardingApplicationUseCase,
} from '../use-cases/decide-onboarding-application.use-cases';
import { REVIEWABLE_STATUSES } from '../use-cases/review-onboarding-application.use-cases';

/** Turns a finished verification into the application's decision. Repeatable: the sweep retries a hand-back that failed half way. */
@Injectable()
export class OnboardingKycListener implements KycResultListener {
  readonly subjectType = 'onboarding_application' as const;

  @Optional() @Inject(KycGate) private readonly kycGate?: KycGate;

  /** The applicant type's flag (kyc_owner_operator or kyc_enterprise); anything but `checks` holds the queue. */
  async paused(verification: KycVerification): Promise<boolean> {
    if (!this.kycGate) return false;
    const application = await this.applications.findById(verification.subjectId);
    if (!application) return false;
    return (await this.kycGate.mode(application.applicantType)) !== 'checks';
  }
  private readonly logger = new Logger(OnboardingKycListener.name);

  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(ApproveOnboardingApplicationUseCase)
    private readonly approve: ApproveOnboardingApplicationUseCase,
    @Inject(RejectOnboardingApplicationUseCase)
    private readonly reject: RejectOnboardingApplicationUseCase,
    @Inject(VERIFICATION_RESULT_REPOSITORY)
    private readonly results: VerificationResultRepository,
    @Inject(ActivityLogService) private readonly activityLog: ActivityLogService,
    @Inject(KycResultListeners) listeners: KycResultListeners,
    @Optional()
    @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY)
    private readonly idChecks?: OwnerOperatorIdCheckRepository,
    @Optional()
    @Inject(VEHICLE_CHECK_REPOSITORY)
    private readonly vehicleChecks?: VehicleCheckRepository,
  ) {
    listeners.register(this);
  }

  async onFinal(
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<void> {
    const application = await this.applications.findById(
      verification.subjectId,
    );
    // Deleted since it was submitted, or a person has already decided: nothing to apply.
    if (!application || !REVIEWABLE_STATUSES.includes(application.status)) {
      return;
    }

    const applied = await attempt(() => this.apply(application, verification, results));
    if (applied.ok) return;
    this.logger.error(`onboarding_kyc_apply_failed:${application.reference}:${errorName(applied.error)}`);
    await this.markUnderReview(application, 'Automated checks could not be completed.');
    await this.recordDecision(application.id, 'manual review');
  }

  private async apply(
    application: StoredOnboardingApplication,
    verification: KycVerification,
    results: readonly KycStoredCheckResult[],
  ): Promise<void> {
    const uploadIdentity = verification.checks.includes('identity')
      ? null
      : await this.uploadIdentity(application);
    const uploadVehicles = await this.uploadVehicles(application, verification);
    const upload = [...(uploadIdentity ? [uploadIdentity] : []), ...uploadVehicles];
    // The reviewer's evidence: which registry said what, for this application.
    await this.results.replaceForApplication(application.id, [
      ...upload,
      ...results.map((result) => asStoredResult(application.id, result)),
    ]);

    // A person already opened it (a document review moves it to under_review), so the decision is theirs.
    if (application.status !== 'submitted') {
      await this.recordDecision(application.id, 'left to the reviewer');
      return;
    }

    if (verification.state === 'passed') {
      await this.approve.executeAsSystem(application.id);
      await this.recordDecision(application.id, 'approve');
      return;
    }

    const decision = decideAutomatically(
      application.applicantType,
      [...upload, ...results.map(asCheckResult)],
      verification.contradiction ? [verification.contradiction] : [],
    );

    if (verification.state === 'failed') {
      await this.reject.executeAsSystem(application.id, decision.reason);
      await this.recordDecision(application.id, 'reject');
      return;
    }

    // A machine that said no may not reject here, so a person confirms the detail.
    await this.markUnderReview(
      application,
      decision.outcome === 'manual_review'
        ? decision.reason
        : `The checks need a person to confirm them: ${decision.reason}`,
    );
    await this.recordDecision(application.id, 'manual review');
  }

  /** An owner operator's identity, cleared when the ID card was uploaded rather than by this verification. */
  private async uploadIdentity(
    application: StoredOnboardingApplication,
  ): Promise<StoredVerificationResult | null> {
    const found = await identityCheckAtUpload(this.idChecks, application);
    if (found.state !== 'cleared') return null;
    return { ...identityResultOf(found.check), id: found.check.id, applicationId: application.id };
  }

  /** Vehicles whose plate cleared when the licence was uploaded, so this verification did not ask about them. */
  private async uploadVehicles(
    application: StoredOnboardingApplication,
    verification: KycVerification,
  ): Promise<StoredVerificationResult[]> {
    if (!this.vehicleChecks) return [];
    const vehicles = await this.applications.findVehiclesByApplicationId(application.id);
    const asked = new Set((verification.vehicles ?? []).map((vehicle) => normalizePlate(vehicle.registrationNumber)));
    const found = await vehicleChecksAtUpload(this.vehicleChecks, application, vehicles);
    return found
      .filter((entry) => entry.state === 'cleared' && !asked.has(normalizePlate(entry.check.registrationNumber)))
      .map((entry) => ({ ...vehicleResultOf(entry.check), id: entry.check.id, applicationId: application.id }));
  }

  /** The timeline entry the submit response used to carry, now that deciding is asynchronous. */
  private async recordDecision(
    applicationId: string,
    outcome: 'approve' | 'reject' | 'manual review' | 'left to the reviewer',
  ): Promise<void> {
    // The trail is a record of the decision, never a reason for it to fail.
    await orFallback(
      () =>
        this.activityLog.record({
          tenantId: 'system',
          service: 'auth',
          action: 'onboarding.application.automated_decision',
          entityType: 'onboarding_application',
          entityId: applicationId,
          summary: `Automated decision: ${outcome}`,
          actorId: null,
          actorRole: null,
          actorName: null,
          metadata: { applicationId },
        }),
      undefined,
      (error) => this.logger.warn(`onboarding_decision_trail_failed:${applicationId}:${errorName(error)}`),
    );
  }

  private async markUnderReview(
    application: StoredOnboardingApplication,
    reason: string,
  ): Promise<void> {
    const now = new Date();
    // Never overrides a decision that landed while the checks ran.
    if (!(await this.applications.transitionStatus(application.id, ['submitted'], 'under_review', now))) {
      return;
    }

    const current = await this.applications.findById(application.id);
    if (!current) return;
    await this.applications.save({
      ...current,
      // Held on the application so the queue shows why a person is needed.
      decisionReason: reason,
      updatedAt: now,
    });
  }
}

/** The decision text only needs the verdicts; the provider fields stayed in kyc. */
function asCheckResult(result: KycStoredCheckResult): KybCheckResult {
  return { ...result, fields: [] };
}

/** The reviewer's copy keeps the same id, so a retried hand-back rewrites one row. */
function asStoredResult(
  applicationId: string,
  result: KycStoredCheckResult,
): StoredVerificationResult {
  return { ...result, fields: [], id: result.id, applicationId };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}
