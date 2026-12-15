import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  DOCUMENT_EXTRACTOR,
  KYB_VERIFICATION,
  normalizePlate,
  type DocumentExtractor,
  type KybVerification,
} from '@auth/kyc';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import type {
  StoredOnboardingApplication,
  StoredOnboardingApplicationDocument,
  StoredOnboardingApplicationVehicle,
  VehicleDocumentType,
} from '@auth/onboarding/domain/onboarding-application.repository';
import {
  VEHICLE_CHECK_REPOSITORY,
  expectedVehicleOwner,
  type StoredVehicleCheck,
  type VehicleCheckRepository,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
import { evaluateVehiclePaper } from './vehicle-paper-check';

/**
 * Reads one vehicle document and compares it with the typed vehicle: the plate always, the owner on an owner operator's
 * proof of ownership, the expiry on the licence and the roadworthiness certificate, and the plate registry on the proof
 * of ownership. Every attempt is stored, pass or fail.
 */
@Injectable()
export class OnboardingVehicleCheckService {
  private readonly logger = new Logger(OnboardingVehicleCheckService.name);

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DOCUMENT_EXTRACTOR) private readonly extractor: DocumentExtractor,
    @Inject(KYB_VERIFICATION) private readonly registry: KybVerification,
    @Inject(VEHICLE_CHECK_REPOSITORY) private readonly checks: VehicleCheckRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async run(
    application: StoredOnboardingApplication,
    vehicle: StoredOnboardingApplicationVehicle,
    document: StoredOnboardingApplicationDocument & { documentType: VehicleDocumentType },
    bytes: Buffer,
  ): Promise<StoredVehicleCheck | null> {
    // An environment without the reader skips the upload check; the submit-time checks still ask the registry.
    if (!this.config.documentExtraction.serviceUrl) {
      this.logger.warn(`vehicle_check_skipped:${application.reference}:reader_not_configured`);
      return null;
    }
    const expectedOwner = expectedVehicleOwner(application);
    const draft = await evaluateVehiclePaper(
      { extractor: this.extractor, registry: this.registry },
      {
        applicantType: application.applicantType,
        expectedOwner,
        vehicle,
        registrySubject: { subjectType: 'application', subjectId: application.id },
      },
      document,
      bytes,
    );
    const check: StoredVehicleCheck = {
      ...draft,
      id: this.ids.generate(),
      applicationId: application.id,
      vehicleId: vehicle.id,
      documentId: document.id,
      documentType: document.documentType,
      applicationReference: application.reference,
      applicantType: application.applicantType,
      registrationNumber: normalizePlate(vehicle.registrationNumber),
      make: vehicle.make,
      model: vehicle.model,
      chassisNumber: vehicle.chassisNumber,
      engineNumber: vehicle.engineNumber,
      expectedOwner,
      fileKey: document.fileKey,
      fileName: document.documentName,
      mimeType: document.mimeType,
      applicantName: application.applicantType === 'owner_operator' ? application.contactFullName : application.organizationName,
      email: application.businessEmail,
      phone: application.organizationPhone,
      verifiedBy: null,
      verifiedAt: null,
      createdAt: new Date(),
    };
    await this.checks.save(check);
    if (check.reason) this.logger.warn(`vehicle_check_${check.outcome}:${application.reference}:${check.reason}`);
    return check;
  }
}
