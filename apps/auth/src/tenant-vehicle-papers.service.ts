import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { VEHICLE_PAPER_TYPES } from '@shared/devices';
import { DOCUMENT_EXTRACTOR, KYB_VERIFICATION, normalizePlate, type DocumentExtractor, type KybVerification, type KycCallContext } from '@auth/kyc';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type VehicleDocumentType,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import { inspectDocumentFile, type UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import {
  VEHICLE_CHECK_REPOSITORY,
  VEHICLE_DOCUMENT_NAME,
  applicantVehicleCheck,
  checksExpiry,
  expectedVehicleOwner,
  vehicleCheckMessage,
  type StoredVehicleCheck,
  type VehicleCheckRepository,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
import { evaluateVehiclePaper, type VehiclePaperDraft } from '@auth/onboarding/application/services/vehicle-paper-check';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import { DuplicateChecks } from './duplicate-checks';
import { FleetFactsService } from './fleet-facts.service';
import { EncryptedDocumentStore } from './encrypted-document-store';
import { TENANT_ONBOARDING_REPOSITORY, type TenantOnboardingRepository } from './tenant-onboarding.repository';

export type TenantVehicle = {
  id: string;
  plateNumber: string;
  make: string | null;
  model: string;
  vin: string | null;
  engineNumber: string | null;
  color: string | null;
  papersRequired: boolean;
};

export type PaperStanding = 'passed' | 'verified' | 'review' | 'failed' | 'missing';

export type TenantVehiclePapers = {
  vehicleId: string;
  /** Added in the app, so device requests wait for all three papers. */
  required: boolean;
  cleared: boolean;
  papers: {
    documentType: VehicleDocumentType;
    status: PaperStanding;
    message: string | null;
    fileName: string | null;
    checkedAt: string | null;
  }[];
};

/** Fleet's vehicles, read where they live; auth and fleet share the database. */
@Injectable()
export class TenantVehicleReader {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async find(tenantId: string, ids: readonly string[]): Promise<TenantVehicle[]> {
    if (ids.length === 0 || this.config.persistence.backend === 'in-memory') return [];
    const rows = await (await getAuthOrm(this.config.db)).em.fork().getConnection().execute<TenantVehicle[]>(
      `select id, plate_number "plateNumber", make, model, vin, engine_number "engineNumber", color,
        coalesce(papers_required, false) "papersRequired"
      from fleet_vehicles where tenant_id = ? and id in (?)`,
      [tenantId, [...ids]],
    );
    return rows;
  }
}

/** The vehicle papers check onboarding runs, for a vehicle a tenant adds in the app. */
@Injectable()
export class TenantVehiclePapersService {
  private readonly logger = new Logger(TenantVehiclePapersService.name);

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DOCUMENT_EXTRACTOR) private readonly extractor: DocumentExtractor,
    @Inject(KYB_VERIFICATION) private readonly registry: KybVerification,
    @Inject(VEHICLE_CHECK_REPOSITORY) private readonly checks: VehicleCheckRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(EncryptedDocumentStore) private readonly storage: EncryptedDocumentStore,
    @Inject(TenantVehicleReader) private readonly vehicles: TenantVehicleReader,
    @Optional() @Inject(DuplicateChecks) private readonly duplicates?: DuplicateChecks,
    @Optional() @Inject(FleetFactsService) private readonly fleet?: Pick<FleetFactsService, 'fileVehiclePapers'>,
    @Optional() @Inject(TENANT_ONBOARDING_REPOSITORY) private readonly onboardings?: Pick<TenantOnboardingRepository, 'findByTenantId'>,
  ) {}

  async upload(tenantId: string, vehicleId: string, documentType: unknown, file?: UploadedDocumentFile) {
    const kind = paperType(documentType);
    const [vehicle] = await this.vehicles.find(tenantId, [vehicleId]);
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    const owner = await this.ownerOf(tenantId);
    if (!owner) throw new ConflictException('Vehicle papers can be checked once your account has finished onboarding.');

    const inspected = inspectDocumentFile(kind, file);
    const bytes = (file as UploadedDocumentFile).buffer;
    const fileHash = createHash('sha256').update(bytes).digest('hex');
    if ((!this.duplicates || await this.duplicates.enabled()) && await this.checks.fileUsedOutsideTenant(fileHash, tenantId)) {
      throw new OnboardingValidationError(kind, `This ${VEHICLE_DOCUMENT_NAME[kind]} was already filed for another account. Upload this vehicle's own paper.`);
    }

    const id = this.ids.generate();
    const fileKey = `auth/tenant-vehicles/${tenantId}/${vehicleId}/${kind}-${randomBytes(8).toString('hex')}${inspected.extension}`;
    try {
      await this.storage.putObject({ key: fileKey, body: bytes, contentType: inspected.mimeType, visibility: 'private' });
    } catch (error) {
      this.logger.error(`vehicle_paper_store_failed:${vehicleId}`, error instanceof Error ? error.stack : undefined);
      throw new ServiceUnavailableException('File upload failed');
    }

    const typed = {
      registrationNumber: vehicle.plateNumber,
      make: vehicle.make ?? '',
      model: vehicle.model,
      chassisNumber: vehicle.vin,
      engineNumber: vehicle.engineNumber,
      color: vehicle.color,
    };
    const draft = this.config.documentExtraction.serviceUrl
      ? await evaluateVehiclePaper(
          { extractor: this.extractor, registry: this.registry },
          { applicantType: owner.applicantType, expectedOwner: owner.expectedOwner, vehicle: typed, registrySubject: owner.registrySubject },
          { id, documentType: kind, mimeType: inspected.mimeType },
          bytes,
        )
      : unreadDraft(kind);
    const check: StoredVehicleCheck = {
      ...draft,
      id,
      applicationId: owner.applicationId,
      vehicleId,
      documentId: id,
      documentType: kind,
      applicationReference: owner.reference,
      applicantType: owner.applicantType,
      registrationNumber: normalizePlate(vehicle.plateNumber),
      make: typed.make,
      model: typed.model,
      chassisNumber: typed.chassisNumber,
      engineNumber: typed.engineNumber,
      expectedOwner: owner.expectedOwner,
      fileKey,
      fileName: inspected.documentName,
      mimeType: inspected.mimeType,
      applicantName: owner.name,
      email: owner.email,
      phone: owner.phone,
      verifiedBy: null,
      verifiedAt: null,
      createdAt: new Date(),
      tenantId,
      fileHash,
    };
    await this.checks.save(check);
    if (check.reason) this.logger.warn(`tenant_vehicle_check_${check.outcome}:${vehicleId}:${check.reason}`);
    await this.fileWithFleet(tenantId, check);
    const [papers] = await this.standing(tenantId, [vehicleId]);
    return { check: { ...applicantVehicleCheck(check), message: paperMessage(check) }, papers };
  }

  /** Who the tenant's papers are checked against: its onboarding application, else the account an admin set up for it. */
  private async ownerOf(tenantId: string): Promise<PaperOwner | null> {
    const application = await this.applications.findLatestByTenantId(tenantId);
    if (application) {
      const expectedOwner = expectedVehicleOwner(application);
      return {
        applicationId: application.id,
        reference: application.reference,
        applicantType: application.applicantType,
        expectedOwner,
        name: expectedOwner,
        email: application.businessEmail,
        phone: application.organizationPhone,
        registrySubject: { subjectType: 'application', subjectId: application.id },
      };
    }
    const onboarding = await this.onboardings?.findByTenantId(tenantId);
    if (!onboarding) return null;
    const { company } = onboarding;
    const ownerOperator = onboarding.organizationType === 'owner_operator';
    const expectedOwner = (ownerOperator ? company.contactName : company.companyName)?.trim() ?? '';
    return {
      applicationId: null,
      reference: '',
      applicantType: ownerOperator ? 'owner_operator' : 'enterprise',
      expectedOwner,
      name: expectedOwner || company.companyName,
      email: company.email,
      phone: company.phoneNumber ?? '',
      registrySubject: {},
    };
  }

  /** A paper that passed with an expiry becomes the vehicle's compliance document; a failure here never fails the upload. */
  private async fileWithFleet(tenantId: string, check: StoredVehicleCheck): Promise<void> {
    if (!this.fleet || check.outcome !== 'passed' || !check.licenceExpiry || !checksExpiry(check.documentType)) return;
    const answer = await this.fleet.fileVehiclePapers(tenantId, check.vehicleId, [
      { documentType: check.documentType, expiryDate: check.licenceExpiry },
    ]);
    if (!answer.ok) this.logger.warn(`tenant_vehicle_paper_fleet_failed:${check.vehicleId}:${answer.status}`);
  }

  async standing(tenantId: string, vehicleIds: readonly string[]): Promise<TenantVehiclePapers[]> {
    const ids = [...new Set(vehicleIds.filter(Boolean))].slice(0, 200);
    const [vehicles, checks] = await Promise.all([
      this.vehicles.find(tenantId, ids),
      this.checks.latestForTenantVehicles(tenantId, ids),
    ]);
    return vehicles.map((vehicle) => {
      const plate = normalizePlate(vehicle.plateNumber);
      const papers = VEHICLE_PAPER_TYPES.map((documentType) => {
        const check = checks.find((c) => c.vehicleId === vehicle.id && c.documentType === documentType);
        if (!check) return { documentType, status: 'missing' as const, message: null, fileName: null, checkedAt: null };
        const stale = check.registrationNumber !== plate;
        return {
          documentType,
          status: stale ? 'missing' as const : standingOf(check),
          message: stale ? `The plate changed since this ${VEHICLE_DOCUMENT_NAME[documentType]} was checked. Upload it again.` : paperMessage(check),
          fileName: check.fileName,
          checkedAt: check.createdAt.toISOString(),
        };
      });
      const cleared = papers.every((paper) => paper.status === 'passed' || paper.status === 'verified');
      return { vehicleId: vehicle.id, required: vehicle.papersRequired, cleared, papers };
    });
  }
}

type PaperOwner = {
  applicationId: string | null;
  reference: string;
  applicantType: StoredVehicleCheck['applicantType'];
  /** Empty when no owner name is on file: an owner's paper then goes to an admin. */
  expectedOwner: string;
  name: string;
  email: string;
  phone: string;
  registrySubject: KycCallContext;
};

function paperType(value: unknown): VehicleDocumentType {
  const kind = VEHICLE_PAPER_TYPES.find((type) => type === value);
  if (!kind) throw new OnboardingValidationError('document_type', `document_type must be one of: ${VEHICLE_PAPER_TYPES.join(', ')}`);
  return kind;
}

function standingOf(check: StoredVehicleCheck): PaperStanding {
  if (check.outcome === 'passed') return 'passed';
  if (check.verifiedAt) return 'verified';
  return check.outcome;
}

function paperMessage(check: StoredVehicleCheck): string {
  if (check.verifiedAt) return 'Verified by our team.';
  if (check.outcome === 'review' && check.reason !== 'registry_unsupported') {
    return `Our team is checking your ${VEHICLE_DOCUMENT_NAME[check.documentType]}. The vehicle can be used for device requests once it's verified.`;
  }
  return vehicleCheckMessage(check);
}

/** No document reader in this environment: the paper is kept for an admin to compare by eye. */
function unreadDraft(kind: VehicleDocumentType): VehiclePaperDraft {
  const summary = `No document reader is configured. An admin compares the ${VEHICLE_DOCUMENT_NAME[kind]} with the vehicle.`;
  return {
    outcome: 'review', reason: 'reader_unavailable', summary, mismatchedFields: [], mismatches: [],
    steps: [{ step: 'ocr', verdict: 'unavailable', summary, provider: null }],
    licencePlate: null, licenceMake: null, licenceModel: null, licenceOwner: null, licenceExpiry: null, registryOwner: null, provider: null,
  };
}
