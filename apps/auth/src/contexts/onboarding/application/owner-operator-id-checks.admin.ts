import { Inject, Injectable, Optional } from '@nestjs/common';
import { EncryptedDocumentStore } from '../../../encrypted-document-store';
import { LivenessSessions, livenessView, type StoredLivenessSession } from '@auth/kyc';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  checkState,
  leadingHead,
  newestAttempt,
  reviewApplicantState,
  type KycReviewApplicant,
} from '@auth/onboarding/domain/kyc-review-applicant';
import {
  VEHICLE_CHECK_REASON_LABEL,
  VEHICLE_CHECK_REPOSITORY,
  VEHICLE_CHECK_STEP_LABEL,
  VEHICLE_DOCUMENT_NAME,
  type StoredVehicleCheck,
  type VehicleCheckRepository,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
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

function toVehicleAttempt(check: StoredVehicleCheck) {
  return {
    id: check.id,
    vehicleId: check.vehicleId,
    documentId: check.documentId,
    documentType: check.documentType,
    documentLabel: documentLabel(check),
    outcome: check.outcome,
    reason: check.reason,
    reasonLabel: check.reason ? VEHICLE_CHECK_REASON_LABEL[check.reason] : null,
    summary: check.summary,
    mismatchedFields: check.mismatchedFields,
    registrationNumber: check.registrationNumber,
    make: check.make,
    model: check.model,
    expectedOwner: check.expectedOwner,
    licencePlate: check.licencePlate,
    licenceMake: check.licenceMake,
    licenceModel: check.licenceModel,
    licenceOwner: check.licenceOwner,
    licenceExpiry: check.licenceExpiry,
    registryOwner: check.registryOwner,
    provider: check.provider,
    steps: check.steps.map((step) => ({ ...step, label: VEHICLE_CHECK_STEP_LABEL[step.step] })),
    hasFile: check.fileKey !== null,
    verifiedBy: check.verifiedBy,
    verifiedAt: check.verifiedAt?.toISOString() ?? null,
    createdAt: check.createdAt.toISOString(),
  };
}

function documentLabel(check: StoredVehicleCheck): string {
  const name = VEHICLE_DOCUMENT_NAME[check.documentType];
  return `${name[0]!.toUpperCase()}${name.slice(1)}`;
}

/** One group per vehicle paper: each is checked, failed and verified on its own. */
function vehicleGroups(checks: StoredVehicleCheck[]) {
  const groups = new Map<string, StoredVehicleCheck[]>();
  for (const check of checks) {
    const key = `${check.vehicleId}:${check.documentType}`;
    groups.set(key, [...(groups.get(key) ?? []), check]);
  }
  return [...groups.values()].map((attempts) => {
    const latest = attempts[0]!;
    return {
      vehicleId: latest.vehicleId,
      documentType: latest.documentType,
      documentLabel: documentLabel(latest),
      registrationNumber: latest.registrationNumber,
      make: latest.make,
      model: latest.model,
      latestCheckId: latest.id,
      status: STATUS[checkState(latest)],
      attemptCount: attempts.length,
      attempts: attempts.map(toVehicleAttempt),
    };
  });
}

/** One applicant on the admin KYC review list: ID card attempts and each vehicle's licence attempts. */
export function toIdCheckSubmission(applicant: KycReviewApplicant) {
  const state = reviewApplicantState(applicant);
  const newest = newestAttempt(applicant).check;
  const lead = leadingHead(applicant);
  const reasonLabel = lead.kind === 'identity'
    ? lead.check.reason ? ID_CHECK_REASON_LABEL[lead.check.reason] : null
    : lead.check.reason ? VEHICLE_CHECK_REASON_LABEL[lead.check.reason] : null;
  const prefix = lead.kind === 'vehicle' ? `Vehicle ${lead.check.registrationNumber}, ${VEHICLE_DOCUMENT_NAME[lead.check.documentType]}: ` : '';
  const decided = reviewHeadsDecision(applicant);
  const identity = applicant.identity;
  return {
    subjectType: applicant.applicantType,
    subjectId: applicant.applicationId ?? applicant.tenantId,
    name: newest.applicantName,
    email: newest.email as string | null,
    phone: newest.phone as string | null,
    partner: null,
    status: STATUS[state],
    failed: state === 'failed',
    submittedAt: newest.createdAt.toISOString(),
    decidedAt: state === 'manual_review' ? null : (decided?.verifiedAt ?? newest.createdAt).toISOString(),
    decidedBy: state === 'manual_review'
      ? null
      : decided?.verifiedBy
        ? { kind: 'admin' as const, id: decided.verifiedBy.id, email: decided.verifiedBy.email }
        : { kind: 'system' as const },
    decisionReason: `${prefix}${reasonLabel ? `${reasonLabel}. ${lead.check.summary}` : lead.check.summary}`,
    checks: lead.kind === 'identity'
      ? lead.check.steps.map((step) => ({ check: step.step, label: STEP_LABEL[step.step], verdict: step.verdict }))
      : lead.check.steps.map((step) => ({ check: step.step, label: VEHICLE_CHECK_STEP_LABEL[step.step], verdict: step.verdict })),
    ownerOperator: {
      applicationId: applicant.applicationId,
      tenantId: applicant.tenantId,
      applicationReference: newest.applicationReference,
      applicantType: applicant.applicantType,
      latestCheckId: identity[0]?.id ?? null,
      attemptCount: identity.length,
      ...(identity[0] ? toAttempt(identity[0]) : {}),
      attempts: identity.map(toAttempt),
      vehicles: vehicleGroups(applicant.vehicles),
    },
  };
}

/** The newest admin verification among the checks, for "decided by". */
function reviewHeadsDecision(applicant: KycReviewApplicant) {
  return [...applicant.identity, ...applicant.vehicles]
    .filter((check) => check.verifiedAt)
    .sort((a, b) => b.verifiedAt!.getTime() - a.verifiedAt!.getTime())[0] ?? null;
}

/** The owner operator's liveness result beside the ID card attempts. */
function withLiveness(item: ReturnType<typeof toIdCheckSubmission>, session: StoredLivenessSession | undefined) {
  return { ...item, ownerOperator: { ...item.ownerOperator, liveness: livenessView(session ?? null) } };
}

export type IdCheckSubmission = ReturnType<typeof withLiveness>;

export type IdCheckVerifyResult =
  | { kind: 'not_found' }
  | { kind: 'superseded' }
  | { kind: 'verified'; item: IdCheckSubmission; check: StoredOwnerOperatorIdCheck };

export type VehicleCheckVerifyResult =
  | { kind: 'not_found' }
  | { kind: 'superseded' }
  | { kind: 'verified'; item: IdCheckSubmission; check: StoredVehicleCheck };

/** Owner-operator ID card checks for the platform admin KYC review. */
@Injectable()
export class OwnerOperatorIdChecksAdmin {
  constructor(
    @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY) private readonly checks: OwnerOperatorIdCheckRepository,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(EncryptedDocumentStore) private readonly storage: EncryptedDocumentStore,
    @Optional() @Inject(VEHICLE_CHECK_REPOSITORY) private readonly vehicleChecks?: VehicleCheckRepository,
    @Optional() @Inject(LivenessSessions) private readonly liveness?: LivenessSessions,
  ) {}

  async list(filter: IdCheckListFilter, window: number) {
    const found = await this.checks.listApplicants(filter, window);
    const ids = found.items.flatMap((item) => item.applicationId ?? []);
    const standings = await this.liveness?.standings('application', ids);
    return {
      ...found,
      items: found.items.map((item) => withLiveness(toIdCheckSubmission(item), item.applicationId ? standings?.get(item.applicationId) : undefined)),
    };
  }

  /** Lets the applicant continue with the card they uploaded; only the newest attempt can be let through. */
  async verify(id: string, verifier: IdCheckVerifier): Promise<IdCheckVerifyResult> {
    const check = await this.checks.findById(id);
    if (!check || check.outcome === 'passed') return { kind: 'not_found' };
    if (check.verifiedAt) return { kind: 'verified', item: await this.applicant(check.applicationId), check };
    const latest = await this.checks.latestForApplication(check.applicationId);
    if (latest?.id !== check.id) return { kind: 'superseded' };

    const now = new Date();
    const verified: StoredOwnerOperatorIdCheck = { ...check, verifiedBy: verifier, verifiedAt: now };
    await this.checks.save(verified);

    await this.approveDocument(check.documentId, verifier.id, now);
    return { kind: 'verified', item: await this.applicant(verified.applicationId), check: verified };
  }

  /** Lets the applicant continue with the vehicle paper they uploaded; only that paper's newest attempt can be let through. */
  async verifyVehicle(id: string, verifier: IdCheckVerifier): Promise<VehicleCheckVerifyResult> {
    const check = await this.vehicleChecks?.findById(id);
    if (!check || check.outcome === 'passed') return { kind: 'not_found' };
    if (check.verifiedAt) return { kind: 'verified', item: await this.subject(check), check };
    const latest = await this.vehicleChecks!.latestForDocument(check.vehicleId, check.documentType);
    if (latest?.id !== check.id) return { kind: 'superseded' };

    const now = new Date();
    const verified: StoredVehicleCheck = { ...check, verifiedBy: verifier, verifiedAt: now };
    await this.vehicleChecks!.save(verified);
    await this.approveDocument(check.documentId, verifier.id, now);
    return { kind: 'verified', item: await this.subject(check), check: verified };
  }

  /** A short-lived link to the vehicle paper one attempt uploaded. */
  async vehicleFileLink(id: string): Promise<{ url: string } | null> {
    const check = await this.vehicleChecks?.findById(id);
    if (!check?.fileKey) return null;
    return { url: await this.presign(check.fileKey, check.fileName ?? check.documentType.replace(/_/g, '-'), check.mimeType) };
  }

  private async approveDocument(documentId: string, reviewer: string, now: Date): Promise<void> {
    const document = await this.applications.findDocumentById(documentId);
    if (document && (document.status === 'rejected' || (document.status === 'pending' && document.rejectionReason))) {
      await this.applications.saveDocument({
        ...document,
        status: 'approved',
        rejectionReason: null,
        reviewedBy: reviewer,
        reviewedAt: now,
        updatedAt: now,
      });
    }
  }

  private presign(key: string, name: string, mimeType: string | null): Promise<string> {
    return this.storage.createPresignedDownloadUrl({
      key,
      expiresIn: FILE_LINK_TTL_SECONDS,
      responseContentType: mimeType ?? undefined,
      responseContentDisposition: `inline; filename="${name.replace(/["\\]/g, '')}"`,
    });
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
    return { url: await this.presign(file.key, file.name ?? 'identification-card', file.mimeType) };
  }

  private subject(check: StoredVehicleCheck): Promise<IdCheckSubmission> {
    return check.applicationId ? this.applicant(check.applicationId) : this.tenantApplicant(check.tenantId!);
  }

  /** The papers of a tenant with no onboarding application, as one row of the review list. */
  private async tenantApplicant(tenantId: string): Promise<IdCheckSubmission> {
    const vehicles = await this.vehicleChecks!.attemptsForTenant(tenantId);
    return withLiveness(toIdCheckSubmission({
      applicationId: null,
      tenantId,
      applicantType: vehicles[0]?.applicantType ?? 'owner_operator',
      identity: [],
      vehicles,
    }), undefined);
  }

  private async applicant(applicationId: string): Promise<IdCheckSubmission> {
    const [identity, vehicles, application] = await Promise.all([
      this.checks.attemptsForApplication(applicationId),
      this.vehicleChecks?.attemptsForApplication(applicationId) ?? Promise.resolve([]),
      this.applications.findById(applicationId),
    ]);
    const standings = await this.liveness?.standings('application', [applicationId]);
    return withLiveness(
      toIdCheckSubmission({
        applicationId,
        tenantId: null,
        applicantType: application?.applicantType ?? vehicles[0]?.applicantType ?? 'owner_operator',
        identity,
        vehicles,
      }),
      standings?.get(applicationId),
    );
  }
}
