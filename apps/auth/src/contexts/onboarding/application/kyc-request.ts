import type { KycDocumentType, KycVerificationRequest } from '@auth/kyc';
import { REQUIRED_CHECKS_BY_APPLICANT_TYPE } from '@auth/onboarding/domain/automated-decision';
import type {
  OnboardingDocumentType,
  StoredOnboardingApplication,
  StoredOnboardingApplicationDocument,
  StoredOnboardingApplicationVehicle,
} from '@auth/onboarding/domain/onboarding-application.repository';

/**
 * The document whose identifiers the application also states.
 *
 * A utility bill or a request letter has nothing to contradict, and reading
 * one would put OCR in front of a decision it could not change.
 */
const DOCUMENT_WORTH_READING: Record<
  StoredOnboardingApplication['applicantType'],
  OnboardingDocumentType
> = {
  enterprise: 'cac_document',
  owner_operator: 'identification_card',
};

/**
 * What kyc should check for this application, and nothing it cannot.
 *
 * Only identifiers the applicant actually supplied are asked about. A blank
 * field produces no result, which the engine reads as an unanswered check
 * rather than a pass.
 */
export function onboardingVerificationRequest(
  application: StoredOnboardingApplication,
  documents: readonly StoredOnboardingApplicationDocument[],
  vehicles: readonly StoredOnboardingApplicationVehicle[],
  /** An owner operator's identity already cleared when the ID card was uploaded. */
  identityCleared = false,
  /** Vehicles whose plate already cleared when the licence was uploaded. */
  clearedVehicleIds: ReadonlySet<string> = new Set(),
): KycVerificationRequest {
  const skipIdentity = identityCleared && application.applicantType === 'owner_operator';
  const licensed = licensedVehicles(documents, vehicles);
  const unchecked = licensed.filter((vehicle) => !clearedVehicleIds.has(vehicle.id));
  const skipVehicles = licensed.length > 0 && unchecked.length === 0;
  const owner =
    application.applicantType === 'owner_operator'
      ? application.contactFullName
      : application.organizationName;
  const document = documents.find(
    (entry) => entry.documentType === DOCUMENT_WORTH_READING[application.applicantType],
  );

  return {
    subjectType: 'onboarding_application',
    subjectId: application.id,
    checks: REQUIRED_CHECKS_BY_APPLICANT_TYPE[application.applicantType].filter(
      (check) => !(skipIdentity && check === 'identity') && !(skipVehicles && check === 'vehicle_registration'),
    ),
    organizationName: application.organizationName,
    contactFullName: application.contactFullName,
    rcNumber: application.rcNumber,
    taxIdentificationNumber: application.taxIdentificationNumber,
    identificationType: application.identificationType,
    identificationNumber: application.identificationNumber,
    vehicles: unchecked.map((vehicle) => ({
      registrationNumber: vehicle.registrationNumber,
      chassisNumber: vehicle.chassisNumber,
      expectedOwnerName: owner,
    })),
    identificationDocument: document && !skipIdentity
      ? {
          documentId: document.id,
          fileKey: document.fileKey,
          mimeType: document.mimeType,
          documentType: document.documentType as KycDocumentType,
        }
      : null,
  };
}

/**
 * Vehicles the applicant filed a licence for. A vehicle with no licence has
 * nothing to check yet, and the submit gate already refuses one.
 */
export function licensedVehicles(
  documents: readonly StoredOnboardingApplicationDocument[],
  vehicles: readonly StoredOnboardingApplicationVehicle[],
): StoredOnboardingApplicationVehicle[] {
  const licensed = new Set(
    documents
      .filter((document) => document.documentType === 'vehicle_license')
      .map((document) => document.vehicleId),
  );
  return vehicles.filter((vehicle) => licensed.has(vehicle.id));
}
