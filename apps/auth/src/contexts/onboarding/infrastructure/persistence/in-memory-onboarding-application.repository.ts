import { Injectable } from '@nestjs/common';
import type {
  ApplicationCounts,
  OnboardingApplicationQueueFilters,
  OnboardingReviewCountFilters,
  OnboardingApplicationRepository,
  OnboardingApplicationStatus,
  OnboardingVerificationChannel,
  StoredOnboardingApplication,
  StoredOnboardingApplicationDocument,
  StoredOnboardingApplicationVehicle,
  StoredOnboardingDeviceRequest,
  StoredOnboardingVerificationCode,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { inReviewQueue } from '@auth/onboarding/domain/onboarding-application.repository';
import type { OnboardingStage } from '@auth/onboarding/domain/onboarding-stage';

// The statuses the applicant can still act on, which is what makes an
// untouched application abandoned rather than merely waiting on us.
const EDITABLE_STATUSES = new Set(['draft', 'changes_requested']);

const LIVE_STATUSES = new Set([
  'draft',
  'submitted',
  'under_review',
  'changes_requested',
]);

@Injectable()
export class InMemoryOnboardingApplicationRepository
  implements OnboardingApplicationRepository
{
  private readonly applications = new Map<string, StoredOnboardingApplication>();
  private readonly documents = new Map<
    string,
    StoredOnboardingApplicationDocument
  >();
  private readonly codes = new Map<string, StoredOnboardingVerificationCode>();
  private readonly vehicles = new Map<
    string,
    StoredOnboardingApplicationVehicle
  >();
  private readonly deviceRequests = new Map<
    string,
    StoredOnboardingDeviceRequest
  >();

  async save(application: StoredOnboardingApplication): Promise<void> {
    this.applications.set(application.id, { ...application });
  }

  async claimPaymentNoticeAttempt(id: string, at: Date, notBefore: Date): Promise<boolean> {
    const application = this.applications.get(id);
    if (!application) return false;
    const last = application.paymentNoticeAttemptedAt;
    if (last && last >= notBefore) return false;
    application.paymentNoticeAttemptedAt = at;
    return true;
  }

  async completePaymentNotice(id: string, tokenHash: string, at: Date): Promise<void> {
    const application = this.applications.get(id);
    if (!application) return;
    application.previousTokenHash = application.tokenHash;
    application.tokenHash = tokenHash;
    application.paymentNotifiedAt = application.paymentNotifiedAt ?? at;
    application.paymentNoticeError = null;
    application.updatedAt = at;
  }

  async recordPaymentNoticeFailure(id: string, error: string): Promise<number> {
    const application = this.applications.get(id);
    if (!application) return 0;
    application.paymentNoticeAttempts = (application.paymentNoticeAttempts ?? 0) + 1;
    application.paymentNoticeError = error.slice(0, 500);
    return application.paymentNoticeAttempts;
  }

  async transitionStatus(
    id: string,
    from: readonly OnboardingApplicationStatus[],
    to: OnboardingApplicationStatus,
    at: Date,
  ): Promise<boolean> {
    const application = this.applications.get(id);
    if (!application || !from.includes(application.status)) return false;
    application.status = to;
    application.updatedAt = at;
    return true;
  }

  async replaceTokenHash(id: string, tokenHash: string): Promise<void> {
    const application = this.applications.get(id);
    if (application) application.tokenHash = tokenHash;
  }

  async touch(id: string, at: Date): Promise<void> {
    const application = this.applications.get(id);
    if (application) application.updatedAt = at;
  }

  async findPaymentNoticePending(maxAttempts: number, limit: number): Promise<StoredOnboardingApplication[]> {
    return [...this.applications.values()]
      .filter(
        (application) =>
          application.status === 'approved' &&
          application.stage === 'payment' &&
          !application.paymentNotifiedAt &&
          (application.paymentNoticeAttempts ?? 0) < maxAttempts,
      )
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .slice(0, limit);
  }

  async findById(id: string): Promise<StoredOnboardingApplication | null> {
    return this.applications.get(id) ?? null;
  }

  async findLatestByTenantId(
    tenantId: string,
  ): Promise<StoredOnboardingApplication | null> {
    return (
      [...this.applications.values()]
        .filter((application) => application.tenantId === tenantId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
    );
  }

  async findByReference(
    reference: string,
  ): Promise<StoredOnboardingApplication | null> {
    return (
      [...this.applications.values()].find(
        (application) => application.reference === reference,
      ) ?? null
    );
  }

  async findLiveByBusinessEmail(
    businessEmail: string,
  ): Promise<StoredOnboardingApplication | null> {
    return (
      [...this.applications.values()]
        .filter(
          (application) =>
            application.businessEmail === businessEmail &&
            LIVE_STATUSES.has(application.status),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
    );
  }

  async countForReview(filters: OnboardingReviewCountFilters): Promise<Partial<Record<OnboardingApplicationStatus, number>>> {
    const counts: Partial<Record<OnboardingApplicationStatus, number>> = {};
    for (const application of this.applications.values()) {
      const at = application.submittedAt ?? application.createdAt;
      if (filters.excludeApplicantType && application.applicantType === filters.excludeApplicantType) continue;
      if ((filters.from && at < filters.from) || (filters.to && at > filters.to)) continue;
      counts[application.status] = (counts[application.status] ?? 0) + 1;
    }
    return counts;
  }

  async findForReview(filters?: OnboardingApplicationQueueFilters): Promise<{
    items: StoredOnboardingApplication[];
    total: number;
  }> {
    const search = filters?.search?.trim().toLowerCase();
    const matches = [...this.applications.values()]
      .filter((application) => {
        if (!inReviewQueue(application.status, filters?.status)) return false;
        if (
          filters?.applicantType &&
          application.applicantType !== filters.applicantType
        )
          return false;
        if (!search) return true;
        return [
          application.organizationName,
          application.businessEmail,
          application.reference,
        ].some((field) => field.toLowerCase().includes(search));
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const page = filters?.page ?? 1;
    const limit = filters?.limit ?? 50;
    const offset = (page - 1) * limit;
    return { items: matches.slice(offset, offset + limit), total: matches.length };
  }

  async findAbandoned(
    lastActivityBefore: Date,
    limit: number,
  ): Promise<StoredOnboardingApplication[]> {
    return [...this.applications.values()]
      .filter(
        (application) =>
          EDITABLE_STATUSES.has(application.status) &&
          application.updatedAt.getTime() < lastActivityBefore.getTime(),
      )
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .slice(0, limit);
  }

  async findSubmittedBefore(
    submittedBefore: Date,
    limit: number,
  ): Promise<StoredOnboardingApplication[]> {
    return [...this.applications.values()]
      .filter(
        (application) =>
          application.status === 'submitted' &&
          (application.submittedAt?.getTime() ?? 0) < submittedBefore.getTime(),
      )
      .sort(
        (a, b) =>
          (a.submittedAt?.getTime() ?? 0) - (b.submittedAt?.getTime() ?? 0),
      )
      .slice(0, limit);
  }

  async findApprovedAtStage(
    stage: OnboardingStage,
    limit: number,
  ): Promise<StoredOnboardingApplication[]> {
    return [...this.applications.values()]
      .filter(
        (application) =>
          application.status === 'approved' && application.stage === stage,
      )
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .slice(0, limit);
  }

  async findSetupLinkFailed(
    attemptedBefore: Date,
    limit: number,
  ): Promise<StoredOnboardingApplication[]> {
    return [...this.applications.values()]
      .filter(
        (application) =>
          application.stage === 'installation' &&
          application.setupLinkStatus === 'failed' &&
          application.setupLinkSentAt !== null &&
          application.setupLinkSentAt.getTime() < attemptedBefore.getTime(),
      )
      .slice(0, limit);
  }

  async deleteApplication(id: string): Promise<void> {
    this.applications.delete(id);
    for (const [key, document] of this.documents) {
      if (document.applicationId === id) this.documents.delete(key);
    }
    for (const [key, vehicle] of this.vehicles) {
      if (vehicle.applicationId === id) this.vehicles.delete(key);
    }
    for (const [key, request] of this.deviceRequests) {
      if (request.applicationId === id) this.deviceRequests.delete(key);
    }
    for (const [key, code] of this.codes) {
      if (code.applicationId === id) this.codes.delete(key);
    }
  }

  async saveVehicle(
    vehicle: StoredOnboardingApplicationVehicle,
  ): Promise<void> {
    this.vehicles.set(vehicle.id, { ...vehicle });
  }

  async findVehicleById(
    id: string,
  ): Promise<StoredOnboardingApplicationVehicle | null> {
    return this.vehicles.get(id) ?? null;
  }

  async findVehiclesByApplicationId(
    applicationId: string,
  ): Promise<StoredOnboardingApplicationVehicle[]> {
    return [...this.vehicles.values()]
      .filter((vehicle) => vehicle.applicationId === applicationId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async findVehicleByRegistration(
    applicationId: string,
    registrationNumber: string,
  ): Promise<StoredOnboardingApplicationVehicle | null> {
    return (
      [...this.vehicles.values()].find(
        (vehicle) =>
          vehicle.applicationId === applicationId &&
          vehicle.registrationNumber === registrationNumber,
      ) ?? null
    );
  }

  async deleteVehicle(id: string): Promise<void> {
    this.vehicles.delete(id);
    for (const [documentId, document] of this.documents) {
      if (document.vehicleId === id) this.documents.delete(documentId);
    }
  }

  async saveDeviceRequest(request: StoredOnboardingDeviceRequest): Promise<void> {
    this.deviceRequests.set(request.id, { ...request });
  }

  async findDeviceRequestById(
    id: string,
  ): Promise<StoredOnboardingDeviceRequest | null> {
    return this.deviceRequests.get(id) ?? null;
  }

  async findDeviceRequestsByApplicationId(
    applicationId: string,
  ): Promise<StoredOnboardingDeviceRequest[]> {
    return [...this.deviceRequests.values()]
      .filter((request) => request.applicationId === applicationId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async deleteDeviceRequest(id: string): Promise<void> {
    this.deviceRequests.delete(id);
  }

  async saveDocument(
    document: StoredOnboardingApplicationDocument,
  ): Promise<void> {
    const replaced = [...this.documents.values()].find(
      (candidate) =>
        candidate.applicationId === document.applicationId &&
        candidate.documentType === document.documentType &&
        candidate.vehicleId === document.vehicleId &&
        candidate.id !== document.id,
    );
    if (replaced) this.documents.delete(replaced.id);
    this.documents.set(document.id, { ...document });
  }

  async findDocumentById(
    id: string,
  ): Promise<StoredOnboardingApplicationDocument | null> {
    return this.documents.get(id) ?? null;
  }

  async countsByApplicationIds(ids: string[]): Promise<Map<string, ApplicationCounts>> {
    return new Map(ids.map((id) => [id, {
      documents: [...this.documents.values()].filter((d) => d.applicationId === id).length,
      vehicles: [...this.vehicles.values()].filter((v) => v.applicationId === id).length,
      devices: [...this.deviceRequests.values()].filter((r) => r.applicationId === id).reduce((n, r) => n + r.quantity, 0),
    }]));
  }

  async findDocumentsByApplicationId(
    applicationId: string,
  ): Promise<StoredOnboardingApplicationDocument[]> {
    return [...this.documents.values()]
      .filter((document) => document.applicationId === applicationId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async findDocumentsByTenantId(
    tenantId: string,
  ): Promise<StoredOnboardingApplicationDocument[]> {
    return [...this.documents.values()]
      .filter((document) => document.tenantId === tenantId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async assignDocumentsToTenant(
    applicationId: string,
    tenantId: string,
  ): Promise<void> {
    for (const document of this.documents.values()) {
      if (document.applicationId === applicationId) document.tenantId = tenantId;
    }
  }

  async deleteDocument(id: string): Promise<void> {
    this.documents.delete(id);
  }

  async saveVerificationCode(
    code: StoredOnboardingVerificationCode,
  ): Promise<void> {
    this.codes.set(code.id, { ...code });
  }

  async findLatestVerificationCode(
    applicationId: string,
    channel: OnboardingVerificationChannel,
  ): Promise<StoredOnboardingVerificationCode | null> {
    return (
      [...this.codes.values()]
        .filter(
          (code) =>
            code.applicationId === applicationId && code.channel === channel,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ??
      null
    );
  }

  async findActiveVerificationCode(
    applicationId: string,
    channel: OnboardingVerificationChannel,
  ): Promise<StoredOnboardingVerificationCode | null> {
    return (
      [...this.codes.values()]
        .filter(
          (code) =>
            code.applicationId === applicationId &&
            code.channel === channel &&
            code.consumedAt === null,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
    );
  }

  async countRecentVerificationCodes(
    applicationId: string,
    channel: OnboardingVerificationChannel,
    since: Date,
  ): Promise<number> {
    return [...this.codes.values()].filter(
      (code) =>
        code.applicationId === applicationId &&
        code.channel === channel &&
        code.createdAt.getTime() >= since.getTime(),
    ).length;
  }

  async countRecentVerificationCodesTo(
    channel: OnboardingVerificationChannel,
    destination: string,
    since: Date,
  ): Promise<number> {
    return [...this.codes.values()].filter(
      (code) =>
        code.channel === channel &&
        code.destination === destination &&
        code.createdAt.getTime() >= since.getTime(),
    ).length;
  }

  async invalidateVerificationCodes(
    applicationId: string,
    channel: OnboardingVerificationChannel,
  ): Promise<void> {
    const now = new Date();
    for (const code of this.codes.values()) {
      if (
        code.applicationId === applicationId &&
        code.channel === channel &&
        code.consumedAt === null
      ) {
        code.consumedAt = now;
      }
    }
  }
}
