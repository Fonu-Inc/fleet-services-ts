import { Inject, Injectable } from '@nestjs/common';
import { ObjectStorageService } from '@shared/object-storage';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  ID_CHECK_REASON_LABEL,
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  applicantState,
  type IdCheckApplicant,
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

const FILE_LINK_TTL_SECONDS = 300;

const STATUS = { failed: 'rejected', manual_review: 'manual_review', verified: 'verified' } as const;

function toAttempt(check: StoredOwnerOperatorIdCheck) {
  return {
    id: check.id,
    documentId: check.documentId,
    outcome: check.outcome,
    reason: check.reason,
    reasonLabel: check.reason ? ID_CHECK_REASON_LABEL[check.reason] : null,
    summary: check.summary,
    identificationType: check.identificationType,
    identificationNumber: check.identificationNumber,
    applicantName: check.applicantName,
    cardName: check.cardName,
    registryName: check.registryName,
    provider: check.provider,
    steps: check.steps,
    hasFile: check.fileKey !== null,
    verifiedBy: check.verifiedBy,
    verifiedAt: check.verifiedAt?.toISOString() ?? null,
    createdAt: check.createdAt.toISOString(),
  };
}

/** One owner operator on the admin KYC review list: their latest ID card attempt, with every attempt behind it. */
export function toIdCheckSubmission({ latest, attempts }: IdCheckApplicant) {
  const state = applicantState(latest);
  const reasonLabel = latest.reason ? ID_CHECK_REASON_LABEL[latest.reason] : null;
  return {
    subjectType: 'owner_operator' as const,
    subjectId: latest.applicationId,
    name: latest.applicantName,
    email: latest.email as string | null,
    phone: latest.phone as string | null,
    partner: null,
    status: STATUS[state],
    failed: state === 'failed',
    submittedAt: latest.createdAt.toISOString(),
    decidedAt: state === 'manual_review' ? null : (latest.verifiedAt ?? latest.createdAt).toISOString(),
    decidedBy: latest.verifiedBy
      ? { kind: 'admin' as const, id: latest.verifiedBy.id, email: latest.verifiedBy.email }
      : state === 'manual_review' ? null : { kind: 'system' as const },
    decisionReason: reasonLabel ? `${reasonLabel}. ${latest.summary}` : latest.summary,
    checks: latest.steps.map((step) => ({ check: step.step, label: STEP_LABEL[step.step], verdict: step.verdict })),
    ownerOperator: {
      applicationId: latest.applicationId,
      applicationReference: latest.applicationReference,
      latestCheckId: latest.id,
      attemptCount: attempts.length,
      ...toAttempt(latest),
      attempts: attempts.map(toAttempt),
    },
  };
}

export type IdCheckSubmission = ReturnType<typeof toIdCheckSubmission>;

export type IdCheckVerifyResult =
  | { kind: 'not_found' }
  | { kind: 'superseded' }
  | { kind: 'verified'; item: IdCheckSubmission; check: StoredOwnerOperatorIdCheck };

/** Owner-operator ID card checks for the platform admin KYC review. */
@Injectable()
export class OwnerOperatorIdChecksAdmin {
  constructor(
    @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY) private readonly checks: OwnerOperatorIdCheckRepository,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
  ) {}

  async list(filter: IdCheckListFilter, window: number) {
    const found = await this.checks.listApplicants(filter, window);
    return { ...found, items: found.items.map(toIdCheckSubmission) };
  }

  /** Lets the applicant continue with the card they uploaded; only the newest attempt can be let through. */
  async verify(id: string, verifier: IdCheckVerifier): Promise<IdCheckVerifyResult> {
    const check = await this.checks.findById(id);
    if (!check || check.outcome === 'passed') return { kind: 'not_found' };
    if (check.verifiedAt) return { kind: 'verified', item: await this.applicant(check), check };
    const latest = await this.checks.latestForApplication(check.applicationId);
    if (latest?.id !== check.id) return { kind: 'superseded' };

    const now = new Date();
    const verified: StoredOwnerOperatorIdCheck = { ...check, verifiedBy: verifier, verifiedAt: now };
    await this.checks.save(verified);

    const documents = await this.applications.findDocumentsByApplicationId(check.applicationId);
    const document = documents.find((entry) => entry.id === check.documentId);
    if (document && (document.status === 'rejected' || (document.status === 'pending' && document.rejectionReason))) {
      await this.applications.saveDocument({
        ...document,
        status: 'approved',
        rejectionReason: null,
        reviewedBy: verifier.id,
        reviewedAt: now,
        updatedAt: now,
      });
    }
    return { kind: 'verified', item: await this.applicant(verified), check: verified };
  }

  /** A short-lived link to the file one attempt uploaded. */
  async fileLink(id: string): Promise<{ url: string } | null> {
    const check = await this.checks.findById(id);
    if (!check) return null;
    let file = check.fileKey ? { key: check.fileKey, name: check.fileName, mimeType: check.mimeType } : null;
    if (!file && (await this.checks.latestForApplication(check.applicationId))?.id === check.id) {
      // Rows from before files were kept: the latest attempt's file is still the application's document.
      const document = await this.applications.findDocumentById(check.documentId);
      if (document) file = { key: document.fileKey, name: document.documentName, mimeType: document.mimeType };
    }
    if (!file) return null;
    const filename = (file.name ?? 'identification-card').replace(/["\\]/g, '');
    const url = await this.storage.createPresignedDownloadUrl({
      key: file.key,
      expiresIn: FILE_LINK_TTL_SECONDS,
      responseContentType: file.mimeType ?? undefined,
      responseContentDisposition: `inline; filename="${filename}"`,
    });
    return { url };
  }

  private async applicant(latest: StoredOwnerOperatorIdCheck): Promise<IdCheckSubmission> {
    const attempts = await this.checks.attemptsForApplication(latest.applicationId);
    return toIdCheckSubmission({ latest: attempts[0] ?? latest, attempts: attempts.length ? attempts : [latest] });
  }
}
