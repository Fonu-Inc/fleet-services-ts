import { createHash } from 'node:crypto';
import { errorMessage, orFallback } from '@shared/errors';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { KycGate } from '../../../../kyc-gate';
import { DuplicateChecks } from '../../../../duplicate-checks';
import { EncryptedDocumentStore } from '../../../../encrypted-document-store';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  IDENTITY_CLAIM_REPOSITORY,
  type IdentityClaimRepository,
} from '@auth/onboarding/domain/identity-claim.repository';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type OnboardingApplicantType,
  type OnboardingDocumentType,
  type StoredOnboardingApplication,
  type StoredOnboardingApplicationDocument,
  type StoredOnboardingApplicationVehicle,
  type VehicleDocumentType,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  applicationDocumentKey,
  assertApplicationEditable,
  isPerVehicleDocument,
  acceptedDocumentTypes,
} from '@auth/onboarding/domain/onboarding-application.support';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import { enforceIdentityClaims } from './support/enforce-identity-claims';
import { loadApplicationView } from './support/load-application-view';
import { touchApplication } from './support/touch-application';
import {
  inspectDocumentFile,
  validateDocumentType,
  type UploadedDocumentFile,
} from '@auth/onboarding/domain/onboarding-document-file';
import { GetOnboardingApplicationUseCase } from './get-onboarding-application.use-case';
import { ID_CHECK_MESSAGES, IdCheckRefusedError, applicantIdCheck, idCheckApplicantMessage } from '@auth/onboarding/domain/owner-operator-id-check';
import { OwnerOperatorIdCheckService } from '../services/owner-operator-id-check.service';
import { OnboardingVehicleCheckService } from '../services/onboarding-vehicle-check.service';
import {
  VEHICLE_DOCUMENT_NAME,
  VehicleCheckRefusedError,
  applicantVehicleCheck,
  vehicleCheckMessage,
  type StoredVehicleCheck,
} from '@auth/onboarding/domain/onboarding-vehicle-check';

/** Who a passed upload-time check approves a document as. */
export const SYSTEM_REVIEWER = 'system';

@Injectable()
export class UploadOnboardingApplicationDocumentUseCase {
  private readonly logger = new Logger(
    UploadOnboardingApplicationDocumentUseCase.name,
  );

  constructor(
    @Inject(ONBOARDING_APPLICATION_REPOSITORY)
    private readonly applications: OnboardingApplicationRepository,
    @Inject(EncryptedDocumentStore)
    private readonly objectStorage: EncryptedDocumentStore,
    @Inject(ID_GENERATOR)
    private readonly idGenerator: IdGenerator,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(IDENTITY_CLAIM_REPOSITORY)
    private readonly identityClaims: IdentityClaimRepository,
    @Inject(OwnerOperatorIdCheckService)
    private readonly idCheck: OwnerOperatorIdCheckService,
    @Optional()
    @Inject(OnboardingVehicleCheckService)
    private readonly vehicleCheck?: OnboardingVehicleCheckService,
    @Optional() @Inject(KycGate) private readonly kycGate?: KycGate,
    @Optional() @Inject(DuplicateChecks) private readonly duplicates?: DuplicateChecks,
  ) {}

  async execute(input: {
    applicationId: string;
    applicationToken: string;
    documentType: unknown;
    vehicleId?: string;
    file?: UploadedDocumentFile;
  }) {
    const application = await this.getApplication.resolve(
      input.applicationId,
      input.applicationToken,
    );
    assertApplicationEditable(application);

    const documentType = validateDocumentType(input.documentType);
    assertRequiredForApplicant(documentType, application.applicantType);
    const vehicle = await this.resolveVehicle(
      application.id,
      documentType,
      input.vehicleId,
    );
    const vehicleId = vehicle?.id ?? null;
    const checksVehicle =
      isPerVehicleDocument(documentType) && vehicle !== null && this.vehicleCheck !== undefined && (await this.kycChecksRun(application));
    const checksId = needsIdCheck(application.applicantType, documentType);
    if (checksId && !application.identificationType) {
      throw new OnboardingValidationError('identificationType', ID_CHECK_MESSAGES.type_missing);
    }
    const inspected = inspectDocumentFile(documentType, input.file);
    const file = input.file as UploadedDocumentFile;

    const key = applicationDocumentKey(
      application.id,
      documentType,
      inspected.extension,
    );

    // The lookup is independent of the put; the row is still written only after the put succeeds.
    const [, documents] = await Promise.all([
      this.storeFile(application.id, key, file.buffer, inspected.mimeType),
      this.applications.findDocumentsByApplicationId(application.id),
    ]);
    const existing = this.findExistingDocument(
      documents,
      documentType,
      vehicleId,
    );
    const now = new Date();
    const document: StoredOnboardingApplicationDocument = {
      id: existing?.id ?? this.idGenerator.generate(),
      applicationId: application.id,
      // Stamped at approval: files stay in the platform prefix, so this column is the only owner record.
      tenantId: existing?.tenantId ?? null,
      vehicleId,
      documentType,
      documentName: inspected.documentName,
      fileKey: key,
      fileHash: createHash('sha256').update(file.buffer).digest('hex'),
      fileSize: file.buffer.byteLength,
      mimeType: inspected.mimeType,
      // A replacement re-enters review even if the previous file was rejected.
      status: 'pending',
      rejectionReason: null,
      reviewedBy: null,
      reviewedAt: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const idCheck = checksId ? await this.idCheck.run(application, document, file.buffer) : null;
    const outcome = idCheck?.check.outcome ?? null;
    const refusal = outcome === 'failed' ? idCheck?.check.reason ?? null : null;
    if (refusal) {
      // Kept for the admin to look at, but not counted as filed.
      document.status = 'rejected';
      document.rejectionReason = idCheck ? idCheckApplicantMessage(idCheck.check) : ID_CHECK_MESSAGES[refusal];
    }
    if (outcome === 'review' && idCheck?.check.reason) {
      // Pending with a note: filed, but the applicant waits for an admin to verify it.
      document.rejectionReason = ID_CHECK_MESSAGES[idCheck.check.reason];
    }
    if (outcome === 'passed') approveBySystem(document, now);

    const vehicleCheck = checksVehicle && isPerVehicleDocument(document.documentType)
      ? await this.vehicleCheck!.run(application, vehicle!, { ...document, documentType: document.documentType }, file.buffer)
      : null;
    if (vehicleCheck) applyVehicleCheck(document, vehicleCheck, now);

    await this.applications.saveDocument(document);

    // Earlier ID cards and vehicle papers stay: each check attempt links to its own file for the admin.
    if (existing && existing.fileKey !== key && !checksId && !vehicleCheck) {
      // Already swallows and logs its own failure, so nothing is gained by waiting.
      void this.removeReplacedObject(existing.fileKey);
    }

    if (refusal && idCheck) {
      await touchApplication(this.applications, application);
      throw new IdCheckRefusedError(
        idCheckApplicantMessage(idCheck.check),
        applicantIdCheck(idCheck.check),
        refusal === 'provider_unavailable' || refusal === 'reader_unavailable',
      );
    }
    if (vehicleCheck?.outcome === 'failed') {
      await touchApplication(this.applications, application);
      throw vehicleRefusal(vehicleCheck);
    }
    if (idCheck?.identificationNumber) {
      application.identificationNumber = idCheck.identificationNumber;
      await this.applications.save({ ...application, updatedAt: new Date() });
    }

    // The conflict check must see the row just saved; the view reads do not, so they run alongside.
    const [, , view] = await Promise.all([
      enforceIdentityClaims(this.identityClaims, this.applications, application, undefined, this.duplicates),
      touchApplication(this.applications, application),
      loadApplicationView(this.applications, application),
    ]);

    return {
      status: true,
      message: 'Document uploaded',
      data: view,
      ...(idCheck ? { idCheck: applicantIdCheck(idCheck.check) } : {}),
      ...(vehicleCheck ? { vehicleCheck: applicantVehicleCheck(vehicleCheck) } : {}),
    };
  }

  /** KYC switched off for the applicant type: vehicle papers are not checked against the registry. */
  private async kycChecksRun(application: StoredOnboardingApplication): Promise<boolean> {
    return ((await this.kycGate?.mode(application.applicantType)) ?? 'checks') === 'checks';
  }

  /** Re-runs the checks on each paper filed for the vehicle after the typed details changed. */
  async recheckVehicle(
    application: StoredOnboardingApplication,
    vehicle: StoredOnboardingApplicationVehicle,
  ): Promise<StoredVehicleCheck[]> {
    if (!this.vehicleCheck || !(await this.kycChecksRun(application))) return [];
    const documents = (await this.applications.findDocumentsByApplicationId(application.id))
      .filter((entry) => entry.vehicleId === vehicle.id && isPerVehicleDocument(entry.documentType));
    const out: StoredVehicleCheck[] = [];
    for (const document of documents) {
      const documentType = document.documentType as VehicleDocumentType;
      let bytes: Buffer;
      try {
        bytes = await this.objectStorage.getObject(document.fileKey, 'private');
      } catch (error) {
        this.logger.warn(`vehicle_recheck_fetch_failed:${application.reference}:${error instanceof Error ? error.name : 'unknown'}`);
        throw new ServiceUnavailableException(`We couldn't check your ${VEHICLE_DOCUMENT_NAME[documentType]} right now. Try again shortly.`);
      }
      const now = new Date();
      const check = await this.vehicleCheck.run(application, vehicle, { ...document, documentType }, bytes);
      if (!check) continue;
      const updated = { ...document, status: 'pending' as const, rejectionReason: null, reviewedBy: null, reviewedAt: null, updatedAt: now };
      applyVehicleCheck(updated, check, now);
      await this.applications.saveDocument(updated);
      out.push(check);
    }
    return out;
  }

  private async storeFile(
    applicationId: string,
    key: string,
    body: Buffer,
    mimeType: string,
  ): Promise<void> {
    try {
      await this.objectStorage.putObject({
        key,
        body,
        // The sniffed type, not the caller's: a mislabelled upload must not be served back under its label.
        contentType: mimeType,
        visibility: 'private',
      });
    } catch (error) {
      this.logger.error(
        `Onboarding document upload failed for application ${applicationId}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new ServiceUnavailableException('File upload failed');
    }
  }

  /** A per-vehicle document must name its vehicle and an application-wide one must not, so licences are counted per vehicle. */
  private async resolveVehicle(
    applicationId: string,
    documentType: OnboardingDocumentType,
    vehicleId?: string,
  ): Promise<StoredOnboardingApplicationVehicle | null> {
    if (!isPerVehicleDocument(documentType)) {
      if (vehicleId) {
        throw new OnboardingValidationError(
          'vehicleId',
          `${documentType} is not uploaded per vehicle`,
        );
      }
      return null;
    }

    if (!vehicleId) {
      throw new OnboardingValidationError(
        'vehicleId',
        `${documentType} must be uploaded against a vehicle`,
      );
    }

    const vehicle = await this.applications.findVehicleById(vehicleId);
    if (!vehicle || vehicle.applicationId !== applicationId) {
      throw new OnboardingValidationError('vehicleId', 'Vehicle not found');
    }
    return vehicle;
  }

  private findExistingDocument(
    documents: StoredOnboardingApplicationDocument[],
    documentType: string,
    vehicleId: string | null,
  ): StoredOnboardingApplicationDocument | null {
    return (
      documents.find(
        (document) =>
          document.documentType === documentType &&
          document.vehicleId === vehicleId,
      ) ?? null
    );
  }

  private async removeReplacedObject(fileKey: string): Promise<void> {
    // The row already points at the new object, so a failed cleanup only orphans a file.
    await orFallback(
      () => this.objectStorage.deleteObject(fileKey, 'private'),
      undefined,
      (error) => this.logger.warn(`Failed to delete replaced onboarding document ${fileKey}: ${errorMessage(error)}`),
    );
  }
}

function assertRequiredForApplicant(
  documentType: OnboardingDocumentType,
  applicantType: OnboardingApplicantType,
): void {
  if (acceptedDocumentTypes(applicantType).includes(documentType)) return;
  throw new OnboardingValidationError(
    'document_type',
    `${documentType} is not accepted for ${applicantType}`,
  );
}

function approveBySystem(document: StoredOnboardingApplicationDocument, now: Date): void {
  document.status = 'approved';
  document.rejectionReason = null;
  document.reviewedBy = SYSTEM_REVIEWER;
  document.reviewedAt = now;
}

/** Passed: approved by the system. Failed: kept for the admin but rejected. Review: pending with a note. */
export function applyVehicleCheck(document: StoredOnboardingApplicationDocument, check: StoredVehicleCheck, now: Date): void {
  if (check.outcome === 'passed') return approveBySystem(document, now);
  document.status = check.outcome === 'failed' ? 'rejected' : 'pending';
  document.rejectionReason = vehicleCheckMessage(check);
}

/** The first refusal speaks for the request, preferring one the applicant can fix over an outage; every check rides along. */
export function vehicleRefusal(check: StoredVehicleCheck, all: StoredVehicleCheck[] = [check]): VehicleCheckRefusedError {
  const failed = all.filter((entry) => entry.outcome === 'failed');
  const lead = failed.find((entry) => !outage(entry)) ?? failed[0] ?? check;
  return new VehicleCheckRefusedError(
    vehicleCheckMessage(lead),
    applicantVehicleCheck(lead),
    outage(lead),
    all.length > 1 ? all.map(applicantVehicleCheck) : undefined,
  );
}

function outage(check: StoredVehicleCheck): boolean {
  return check.reason === 'provider_unavailable' || check.reason === 'reader_unavailable';
}

function needsIdCheck(applicantType: OnboardingApplicantType, documentType: OnboardingDocumentType): boolean {
  return applicantType === 'owner_operator' && documentType === 'identification_card';
}
