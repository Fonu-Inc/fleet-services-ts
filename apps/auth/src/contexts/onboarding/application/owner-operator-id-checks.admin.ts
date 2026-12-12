import { Inject, Injectable } from '@nestjs/common';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  ID_CHECK_REASON_LABEL,
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  type IdCheckListFilter,
  type IdCheckStepName,
  type IdCheckVerifier,
  type OwnerOperatorIdCheckRepository,
  type StoredOwnerOperatorIdCheck,
} from '@auth/onboarding/domain/owner-operator-id-check';

const STEP_LABEL: Record<IdCheckStepName, string> = {
  ocr: 'ID card read',
  name_match: 'Name on the ID card',
  registry: 'Identity registry',
};

/** One failed owner-operator ID card upload, shaped as a row of the admin KYC review list. */
export function toIdCheckSubmission(check: StoredOwnerOperatorIdCheck) {
  const reasonLabel = check.reason ? ID_CHECK_REASON_LABEL[check.reason] : null;
  return {
    subjectType: 'owner_operator' as const,
    subjectId: check.id,
    name: check.applicantName,
    email: check.email as string | null,
    phone: check.phone as string | null,
    partner: null,
    status: check.verifiedAt ? ('verified' as const) : ('rejected' as const),
    failed: !check.verifiedAt,
    submittedAt: check.createdAt.toISOString(),
    decidedAt: (check.verifiedAt ?? check.createdAt).toISOString(),
    decidedBy: check.verifiedBy
      ? { kind: 'admin' as const, id: check.verifiedBy.id, email: check.verifiedBy.email }
      : { kind: 'system' as const },
    decisionReason: reasonLabel ? `${reasonLabel}. ${check.summary}` : check.summary,
    checks: check.steps.map((step) => ({ check: step.step, label: STEP_LABEL[step.step], verdict: step.verdict })),
    ownerOperator: {
      applicationId: check.applicationId,
      applicationReference: check.applicationReference,
      documentId: check.documentId,
      reason: check.reason,
      reasonLabel,
      summary: check.summary,
      identificationType: check.identificationType,
      identificationNumber: check.identificationNumber,
      applicantName: check.applicantName,
      cardName: check.cardName,
      registryName: check.registryName,
      provider: check.provider,
      steps: check.steps,
    },
  };
}

export type IdCheckSubmission = ReturnType<typeof toIdCheckSubmission>;

export type IdCheckVerifyResult =
  | { kind: 'not_found' }
  | { kind: 'superseded' }
  | { kind: 'verified'; item: IdCheckSubmission; check: StoredOwnerOperatorIdCheck };

/** Owner-operator ID card failures for the platform admin KYC review. */
@Injectable()
export class OwnerOperatorIdChecksAdmin {
  constructor(
    @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY) private readonly checks: OwnerOperatorIdCheckRepository,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
  ) {}

  async list(filter: IdCheckListFilter, window: number) {
    const found = await this.checks.listFailures(filter, window);
    return { ...found, items: found.items.map(toIdCheckSubmission) };
  }

  /** Lets the applicant continue with the card they uploaded; only the newest attempt can be let through. */
  async verify(id: string, verifier: IdCheckVerifier): Promise<IdCheckVerifyResult> {
    const check = await this.checks.findById(id);
    if (!check || check.outcome !== 'failed') return { kind: 'not_found' };
    if (check.verifiedAt) return { kind: 'verified', item: toIdCheckSubmission(check), check };
    const latest = await this.checks.latestForApplication(check.applicationId);
    if (latest?.id !== check.id) return { kind: 'superseded' };

    const now = new Date();
    const verified: StoredOwnerOperatorIdCheck = { ...check, verifiedBy: verifier, verifiedAt: now };
    await this.checks.save(verified);

    const documents = await this.applications.findDocumentsByApplicationId(check.applicationId);
    const document = documents.find((entry) => entry.id === check.documentId);
    if (document && document.status === 'rejected') {
      await this.applications.saveDocument({
        ...document,
        status: 'approved',
        rejectionReason: null,
        reviewedBy: verifier.id,
        reviewedAt: now,
        updatedAt: now,
      });
    }
    return { kind: 'verified', item: toIdCheckSubmission(verified), check: verified };
  }
}
