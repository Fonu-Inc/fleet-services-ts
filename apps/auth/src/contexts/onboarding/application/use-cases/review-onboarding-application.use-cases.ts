import { Inject, Injectable, Optional } from '@nestjs/common';
import { EncryptedDocumentStore } from '../../../../encrypted-document-store';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import {
  APPLICATION_DECIDER_ROLES,
  APPLICATION_REVIEWER_ROLES,
  ensureSystemActor,
  seesApplication,
} from '../../../../system-authz';
import { Role } from '@shared/rbac';
import { positiveInt } from './support/queue-paging';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  ONBOARDING_APPLICATION_STATUSES,
  ONBOARDING_APPLICANT_TYPES,
  type OnboardingApplicantType,
  type OnboardingApplicationQueueFilters,
  type OnboardingReviewCountFilters,
  type OnboardingApplicationRepository,
  type OnboardingApplicationStatus,
  type StoredOnboardingApplication,
  type StoredOnboardingApplicationDocument,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  ApplicationNotFoundError,
  requestedDeviceCount,
} from '@auth/onboarding/domain/onboarding-application.support';
import {
  stageProgress,
  stageStatusLabel,
} from '@auth/onboarding/domain/onboarding-stage';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import {
  ONBOARDING_PAYMENT_REPOSITORY,
  type OnboardingPaymentRepository,
} from '@auth/onboarding/domain/onboarding-payment.repository';
import { toPaymentReviewViews } from './review-onboarding-payment.use-case';
import { ApplicationDeviceAllocationService } from '../services/application-device-allocation.service';
import {
  VERIFICATION_RESULT_REPOSITORY,
  type VerificationResultRepository,
} from '@auth/onboarding/domain/verification-result.repository';

import {
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  type OwnerOperatorIdCheckRepository,
} from '@auth/onboarding/domain/owner-operator-id-check';
import { VEHICLE_CHECK_REPOSITORY, type VehicleCheckRepository } from '@auth/onboarding/domain/onboarding-vehicle-check';
import { checkState, type KycReviewState } from '@auth/onboarding/domain/kyc-review-applicant';

const DOWNLOAD_URL_TTL_SECONDS = 300;

type DocumentKycCheck = { kind: 'identity' | 'vehicle'; checkId: string; state: KycReviewState };

export class ApplicationNotUnderReviewError extends Error {
  constructor(status: string) {
    super(`An application in ${status} state cannot be reviewed`);
    this.name = 'ApplicationNotUnderReviewError';
  }
}

export class DecisionReasonRequiredError extends Error {
  constructor() {
    super('A reason is required');
    this.name = 'DecisionReasonRequiredError';
  }
}

export class ApplicationDocumentNotFoundError extends Error {
  constructor() {
    super('Application document not found');
    this.name = 'ApplicationDocumentNotFoundError';
  }
}

export const REVIEWABLE_STATUSES: OnboardingApplicationStatus[] = [
  'submitted',
  'under_review',
];

function summarize(application: StoredOnboardingApplication) {
  return {
    id: application.id,
    reference: application.reference,
    applicantType: application.applicantType,
    organizationName: application.organizationName,
    businessEmail: application.businessEmail,
    organizationPhone: application.organizationPhone,
    contactFullName: application.contactFullName,
    contactRole: application.contactRole,
    address: `${application.streetAddress}, ${application.city}, ${application.state}`,
    telecomMaster: {
      numberType: application.telecomMasterNumberType ?? null,
      msisdn: application.telecomMasterMsisdn ?? null,
    },
    status: application.status,
    stage: application.stage,
    // The queue shows a stage and a label beside it. The label is derived from
    // the pair rather than stored, so it cannot drift from the stage it
    // describes.
    stageStatus: stageStatusLabel(application.stage, application.status),
    emailVerified: application.emailVerifiedAt !== null,
    phoneVerified: application.phoneVerifiedAt !== null,
    submittedAt: application.submittedAt?.toISOString() ?? null,
    reviewedBy: application.reviewedBy,
    reviewedAt: application.reviewedAt?.toISOString() ?? null,
    decisionReason: application.decisionReason,
    tenantId: application.tenantId,
    // Whether the setup link reached them. Null before an approval, `failed`
    // when the last send was rejected, which is what puts the retry row on the
    // review screen.
    setupLink: {
      status: application.setupLinkStatus,
      sentAt: application.setupLinkSentAt?.toISOString() ?? null,
      error: application.setupLinkError,
      attempts: application.setupLinkAttempts,
    },
    createdAt: application.createdAt.toISOString(),
  };
}

@Injectable()
export class ListOnboardingApplicationsUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
  ) {}

  async execute(
    accessToken: string,
    filters: {
      status?: string;
      applicantType?: string;
      search?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const actor = await ensureSystemActor(accessToken, this.tokenService, this.users, {
      allowedRoles: APPLICATION_REVIEWER_ROLES,
    });
    const requestedType = asApplicantType(filters.applicantType);
    const enterpriseOnly = actor.role === Role.ORDER_MANAGER;
    if (enterpriseOnly && requestedType && requestedType !== 'enterprise') {
      return {
        status: true,
        message: 'success',
        data: { items: [], total: 0, page: filters.page ?? 1, limit: filters.limit ?? 50 },
      };
    }

    const queueFilters: OnboardingApplicationQueueFilters = {
      status: asStatus(filters.status),
      applicantType: enterpriseOnly ? 'enterprise' : requestedType,
      search: filters.search,
      page: positiveInt(filters.page),
      limit: positiveInt(filters.limit),
    };
    const { items, total } = await this.applications.findForReview(queueFilters);

    // Counted for the whole page in one go: per-row lookups made a 100-row page cost ~300 queries.
    const counts = items.length > 0
      ? await this.applications.countsByApplicationIds(items.map((application) => application.id))
      : new Map();
    const withCounts = items.map((application) => {
      const count = counts.get(application.id);
      return {
        ...summarize(application),
        documentCount: count?.documents ?? 0,
        vehicleCount: count?.vehicles ?? 0,
        deviceCount: count?.devices ?? 0,
      };
    });

    return {
      status: true,
      message: 'success',
      data: {
        items: withCounts,
        total,
        page: filters.page ?? 1,
        limit: filters.limit ?? 50,
      },
    };
  }
}

@Injectable()
export class GetOnboardingApplicationForReviewUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(EncryptedDocumentStore)
    private readonly objectStorage: EncryptedDocumentStore,
    @Inject(VERIFICATION_RESULT_REPOSITORY)
    private readonly verificationResults: VerificationResultRepository,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(ONBOARDING_PAYMENT_REPOSITORY)
    private readonly payments: OnboardingPaymentRepository,
    @Inject(ApplicationDeviceAllocationService)
    private readonly deviceAllocation: ApplicationDeviceAllocationService,
    @Optional()
    @Inject(OWNER_OPERATOR_ID_CHECK_REPOSITORY)
    private readonly idChecks?: OwnerOperatorIdCheckRepository,
    @Optional()
    @Inject(VEHICLE_CHECK_REPOSITORY)
    private readonly vehicleChecks?: VehicleCheckRepository,
  ) {}

  /** The upload-time KYC check that stands for each document it checked, keyed by document id. */
  private async documentChecks(application: StoredOnboardingApplication): Promise<Map<string, DocumentKycCheck>> {
    const [identity, vehicles] = await Promise.all([
      application.applicantType === 'owner_operator' ? this.idChecks?.latestForApplication(application.id) ?? null : null,
      this.vehicleChecks?.latestPerVehicle(application.id) ?? new Map(),
    ]);
    const out = new Map<string, DocumentKycCheck>();
    if (identity) out.set(identity.documentId, { kind: 'identity', checkId: identity.id, state: checkState(identity) });
    for (const check of vehicles.values()) out.set(check.documentId, { kind: 'vehicle', checkId: check.id, state: checkState(check) });
    return out;
  }

  async execute(accessToken: string, applicationId: string) {
    const actor = await ensureSystemActor(accessToken, this.tokenService, this.users, {
      allowedRoles: APPLICATION_REVIEWER_ROLES,
    });

    const application = await this.applications.findById(applicationId);
    if (!application || !seesApplication(actor, application)) throw new ApplicationNotFoundError();

    const [documents, vehicles, deviceRequests, verifications, reviewablePayments, kycChecks] =
      await Promise.all([
        this.applications.findDocumentsByApplicationId(application.id),
        this.applications.findVehiclesByApplicationId(application.id),
        this.applications.findDeviceRequestsByApplicationId(application.id),
        this.verificationResults.findByApplicationId(application.id),
        this.payments.listMismatchedForApplication(application.id, true),
        this.documentChecks(application),
      ]);

    const paymentReviews = toPaymentReviewViews(reviewablePayments);

    return {
      status: true,
      message: 'success',
      data: {
        ...summarize(application),
        progress: stageProgress(application.stage),
        paymentReview: paymentReviews[0] ?? null,
        paymentReviews,
        vehicleCount: vehicles.length,
        deviceCount: requestedDeviceCount(deviceRequests),
        deviceAllocation: await this.deviceAllocation.summary(application).catch(() => null),
        vehicles: vehicles.map((vehicle) => ({
          id: vehicle.id,
          registrationNumber: vehicle.registrationNumber,
          vehicleType: vehicle.vehicleType,
          make: vehicle.make,
          model: vehicle.model,
        })),
        deviceRequests: deviceRequests.map((request) => ({
          id: request.id,
          quantity: request.quantity,
          useCase: request.useCase,
        })),
        // What each registry answered, so a reviewer looking at an application
        // the checks could not settle sees why without leaving the screen.
        verifications: verifications.map((result) => ({
          check: result.check,
          verdict: result.verdict,
          summary: result.summary,
          fields: result.fields,
          provider: result.provider,
          checkedAt: result.checkedAt.toISOString(),
        })),
        documents: await Promise.all(
          documents.map(async (document) => ({
            id: document.id,
            documentType: document.documentType,
            documentName: document.documentName,
            fileSize: document.fileSize,
            mimeType: document.mimeType,
            status: document.status,
            rejectionReason: document.rejectionReason,
            reviewedBy: document.reviewedBy,
            reviewedAt: document.reviewedAt?.toISOString() ?? null,
            uploadedAt: document.createdAt.toISOString(),
            vehicleId: document.vehicleId,
            // Set when an upload-time KYC check decides this document; the reviewer verifies it on KYC Review instead.
            kycCheck: kycChecks.get(document.id) ?? null,
            // Short-lived and generated per request: these are identity
            // documents, so no durable link to them is ever handed out.
            downloadUrl: await this.presign(document),
          })),
        ),
      },
    };
  }

  private async presign(
    document: StoredOnboardingApplicationDocument,
  ): Promise<string | null> {
    try {
      return await this.objectStorage.createPresignedDownloadUrl({
        key: document.fileKey,
        expiresIn: DOWNLOAD_URL_TTL_SECONDS,
        responseContentType: document.mimeType || undefined,
      });
    } catch {
      return null;
    }
  }
}

export class ApplicationDocumentLinkUnavailableError extends Error {
  constructor() {
    super('Could not create a download link for this document');
    this.name = 'ApplicationDocumentLinkUnavailableError';
  }
}

/**
 * One fresh, short-lived link for a single review document. The detail response
 * presigns every document; the viewer only needs the one the reviewer opened.
 */
@Injectable()
export class GetOnboardingApplicationDocumentLinkUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(EncryptedDocumentStore)
    private readonly objectStorage: EncryptedDocumentStore,
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly users: UserRepository,
  ) {}

  async execute(
    accessToken: string,
    applicationId: string,
    documentId: string,
  ) {
    const actor = await ensureSystemActor(accessToken, this.tokenService, this.users, {
      allowedRoles: APPLICATION_REVIEWER_ROLES,
    });

    const application = await this.applications.findById(applicationId);
    if (!application || !seesApplication(actor, application)) throw new ApplicationNotFoundError();

    const document = await this.applications.findDocumentById(documentId);
    if (!document || document.applicationId !== application.id) {
      throw new ApplicationDocumentNotFoundError();
    }

    return this.linkFor(document);
  }

  /** Inline and download links for one stored document. */
  async linkFor(document: StoredOnboardingApplicationDocument) {
    let url: string;
    let downloadUrl: string;
    const filename = document.documentName.replace(/["\\]/g, '');
    try {
      [url, downloadUrl] = await Promise.all([
        this.objectStorage.createPresignedDownloadUrl({
          key: document.fileKey,
          expiresIn: DOWNLOAD_URL_TTL_SECONDS,
          responseContentType: document.mimeType || undefined,
          responseContentDisposition: `inline; filename="${filename}"`,
        }),
        this.objectStorage.createPresignedDownloadUrl({
          key: document.fileKey,
          expiresIn: DOWNLOAD_URL_TTL_SECONDS,
          responseContentType: document.mimeType || undefined,
          responseContentDisposition: `attachment; filename="${filename}"`,
        }),
      ]);
    } catch {
      throw new ApplicationDocumentLinkUnavailableError();
    }

    return {
      status: true,
      message: 'success',
      data: {
        id: document.id,
        documentName: document.documentName,
        mimeType: document.mimeType,
        fileSize: document.fileSize,
        url,
        downloadUrl,
        expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
      },
    };
  }
}

@Injectable()
export class ReviewOnboardingApplicationDocumentUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
  ) {}

  async execute(input: {
    accessToken: string;
    applicationId: string;
    documentId: string;
    decision: 'approved' | 'rejected';
    reason?: string;
  }) {
    const actor = await ensureSystemActor(
      input.accessToken,
      this.tokenService,
      this.users,
      { allowedRoles: APPLICATION_DECIDER_ROLES },
    );

    const application = await this.applications.findById(input.applicationId);
    if (!application || !seesApplication(actor, application)) throw new ApplicationNotFoundError();
    if (!REVIEWABLE_STATUSES.includes(application.status)) {
      throw new ApplicationNotUnderReviewError(application.status);
    }

    const document = await this.applications.findDocumentById(input.documentId);
    if (!document || document.applicationId !== application.id) {
      throw new ApplicationDocumentNotFoundError();
    }

    const reason = input.reason?.trim();
    if (input.decision === 'rejected' && !reason) {
      throw new DecisionReasonRequiredError();
    }

    const now = new Date();
    await this.applications.saveDocument({
      ...document,
      status: input.decision,
      rejectionReason: input.decision === 'rejected' ? (reason ?? null) : null,
      reviewedBy: actor.id,
      reviewedAt: now,
      updatedAt: now,
    });

    await this.applications.transitionStatus(application.id, ['submitted'], 'under_review', now);

    return {
      status: true,
      message:
        input.decision === 'approved' ? 'Document approved' : 'Document rejected',
      data: { documentId: document.id, status: input.decision },
    };
  }
}

function asStatus(value?: string): OnboardingApplicationStatus | undefined {
  return oneOf(value, ONBOARDING_APPLICATION_STATUSES, 'status');
}

function asApplicantType(value?: string): OnboardingApplicantType | undefined {
  return oneOf(value, ONBOARDING_APPLICANT_TYPES, 'applicantType');
}

/** A filter value outside the list is refused: ignoring it lists everything while reading as filtered. */
function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], field: string): T | undefined {
  const candidate = value?.trim();
  if (!candidate) return undefined;
  if ((allowed as readonly string[]).includes(candidate)) return candidate as T;
  throw new OnboardingValidationError(field, `${field} must be one of: ${allowed.join(', ')}`);
}

/** The four cards above the KYC review queue. */
@Injectable()
export class GetOnboardingReviewSummaryUseCase {
  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
  ) {}

  async execute(accessToken: string, filters: OnboardingReviewCountFilters = {}) {
    const actor = await ensureSystemActor(accessToken, this.tokenService, this.users, {
      allowedRoles: APPLICATION_REVIEWER_ROLES,
    });

    const enterpriseOnly = actor.role === Role.ORDER_MANAGER;
    const counts: Partial<Record<OnboardingApplicationStatus, number>> =
      enterpriseOnly && filters.excludeApplicantType === 'enterprise'
        ? {}
        : await this.applications.countForReview(
            enterpriseOnly ? { ...filters, excludeApplicantType: 'owner_operator' } : filters,
          );
    const countOf = (...statuses: OnboardingApplicationStatus[]) =>
      statuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0);

    return {
      status: true,
      message: 'success',
      data: {
        total: Object.values(counts).reduce((sum, count) => sum + (count ?? 0), 0),
        notSubmitted: countOf('draft'),
        // Submitted and under review are both waiting on the platform; the
        // screen makes no distinction between them.
        pendingReview: countOf('submitted', 'under_review'),
        approved: countOf('approved'),
        rejected: countOf('rejected'),
        changesRequested: countOf('changes_requested'),
      },
    };
  }
}
