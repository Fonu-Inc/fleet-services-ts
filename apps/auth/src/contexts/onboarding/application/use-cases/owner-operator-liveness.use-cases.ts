import { Inject, Injectable, Optional } from '@nestjs/common';
import { LivenessSessions, LivenessUnavailableError, type StoredLivenessSession } from '@auth/kyc';
import { KycGate, KycUnavailableError } from '../../../../kyc-gate';
import { assertApplicationEditable } from '@auth/onboarding/domain/onboarding-application.support';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import type { StoredOnboardingApplication } from '@auth/onboarding/domain/onboarding-application.repository';
import {
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  type OwnerOperatorIdCheckRepository,
} from '@auth/onboarding/domain/owner-operator-id-check';
import { GetOnboardingApplicationUseCase } from './get-onboarding-application.use-case';

export const LIVENESS_MESSAGES = {
  owner_operator_only: 'The liveness check is only for owner operator applications.',
  id_card_first: 'Upload your ID card and pass its check before the liveness check.',
  not_passed: 'Complete the liveness check before you submit.',
} as const;

export function livenessView(session: StoredLivenessSession | null) {
  return {
    status: session?.status ?? ('none' as const),
    provider: session?.provider ?? null,
    reason: session?.reason ?? null,
    livenessScore: session?.livenessScore ?? null,
    matchScore: session?.matchScore ?? null,
    updatedAt: session?.updatedAt.toISOString() ?? null,
  };
}

/** The owner operator's liveness widget, served by whichever KYC provider leads when it starts. */
@Injectable()
export class OwnerOperatorLivenessUseCases {
  constructor(
    @Inject(GetOnboardingApplicationUseCase) private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(LivenessSessions) private readonly liveness: LivenessSessions,
    @Optional() @Inject(KycGate) private readonly kycGate?: KycGate,
    @Optional() @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY) private readonly idChecks?: OwnerOperatorIdCheckRepository,
  ) {}

  async open(applicationId: string, applicationToken: string) {
    const application = await this.ownerOperator(applicationId, applicationToken);
    assertApplicationEditable(application);
    const mode = (await this.kycGate?.mode('owner_operator')) ?? 'checks';
    if (mode === 'unavailable') throw new KycUnavailableError();
    const subject = { type: 'application' as const, id: application.id };
    if (mode === 'pass') {
      const session = await this.liveness.passUnchecked(subject);
      return this.opened(session, null);
    }

    const check = await this.idChecks?.latestForApplication(application.id);
    if (!check || (check.outcome === 'failed' && !check.verifiedAt)) {
      throw new OnboardingValidationError('identification_card', LIVENESS_MESSAGES.id_card_first);
    }
    try {
      const { session, launch } = await this.liveness.open(subject, {
        identificationType: application.identificationType,
        identificationNumber: application.identificationNumber,
      });
      return this.opened(session, launch);
    } catch (error) {
      if (error instanceof LivenessUnavailableError) throw new KycUnavailableError();
      throw error;
    }
  }

  async status(applicationId: string, applicationToken: string) {
    const application = await this.ownerOperator(applicationId, applicationToken);
    const session = await this.liveness.status({ type: 'application', id: application.id });
    return { status: true, message: 'success', data: livenessView(session) };
  }

  private opened(session: StoredLivenessSession, launch: unknown) {
    return {
      status: true,
      message: session.status === 'passed' ? 'Liveness already passed' : 'Liveness session ready',
      data: { sessionId: session.id, status: session.status, provider: session.provider, launch },
    };
  }

  private async ownerOperator(applicationId: string, applicationToken: string): Promise<StoredOnboardingApplication> {
    const application = await this.getApplication.resolve(applicationId, applicationToken);
    if (application.applicantType !== 'owner_operator') {
      throw new OnboardingValidationError('liveness', LIVENESS_MESSAGES.owner_operator_only);
    }
    return application;
  }
}
