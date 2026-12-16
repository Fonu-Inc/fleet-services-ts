import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  ACCEPTED_DOCUMENTS_BY_APPLICANT_TYPE,
  PER_VEHICLE_DOCUMENT_TYPES,
  REQUIRED_DOCUMENTS_BY_APPLICANT_TYPE,
  RETURNING_CUSTOMER_DOCUMENTS,
  type OnboardingApplicantType,
  type OnboardingDocumentType,
  type OnboardingVerificationChannel,
  type VehicleDocumentType,
  type StoredOnboardingApplication,
  type StoredOnboardingApplicationDocument,
  type StoredOnboardingApplicationVehicle,
  type StoredOnboardingDeviceRequest,
} from './onboarding-application.repository';
import type { StoredOnboardingPayment } from './onboarding-payment.repository';

export const APPLICATION_TOKEN_BYTES = 32;
export const VERIFICATION_CODE_TTL_MS = 10 * 60 * 1000;
export const VERIFICATION_MAX_ATTEMPTS = 5;
export const VERIFICATION_RESEND_COOLDOWN_MS = 60 * 1000;
export const VERIFICATION_MAX_SENDS_PER_HOUR = 5;
/** Across every application, so a number cannot be flooded by opening new ones. */
export const VERIFICATION_MAX_SENDS_PER_PHONE_PER_HOUR = 5;
export const VERIFICATION_MAX_SENDS_PER_PHONE_PER_DAY = 10;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** How long an unsubmitted application survives untouched, measured from its last activity. */
export const DRAFT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export class ApplicationNotFoundError extends Error {
  constructor() {
    super('Application not found');
    this.name = 'ApplicationNotFoundError';
  }
}

export class ApplicationNotEditableError extends Error {
  constructor(status: string) {
    super(`An application in ${status} state cannot be changed`);
    this.name = 'ApplicationNotEditableError';
  }
}

export class BusinessEmailInUseError extends Error {
  constructor() {
    super('An account or application already exists for this email');
    this.name = 'BusinessEmailInUseError';
  }
}

export function generateApplicationToken(): string {
  return randomBytes(APPLICATION_TOKEN_BYTES).toString('base64url');
}

export function hashApplicationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateVerificationCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Hashed and compared with timingSafeEqual, so a stored value never reveals the code and a guess cannot be narrowed. */
export function verificationCodeMatches(code: string, codeHash: string): boolean {
  const candidate = Buffer.from(hashApplicationToken(code), 'hex');
  const expected = Buffer.from(codeHash, 'hex');
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

export function generateApplicationReference(): string {
  const suffix = randomBytes(4).toString('hex').toUpperCase();
  return `APP-${new Date().getFullYear()}-${suffix}`;
}

export function draftExpiresAt(
  application: StoredOnboardingApplication,
): Date {
  return new Date(application.updatedAt.getTime() + DRAFT_LIFETIME_MS);
}

export function isDraftExpired(
  application: StoredOnboardingApplication,
  now: Date = new Date(),
): boolean {
  if (!isApplicationEditable(application)) return false;
  return draftExpiresAt(application).getTime() <= now.getTime();
}

export function isApplicationEditable(
  application: StoredOnboardingApplication,
): boolean {
  return (
    application.status === 'draft' || application.status === 'changes_requested'
  );
}

export function assertApplicationEditable(
  application: StoredOnboardingApplication,
): void {
  if (!isApplicationEditable(application)) {
    throw new ApplicationNotEditableError(application.status);
  }
}

type LatestPayment = Pick<StoredOnboardingPayment, 'status'> | null;

/** Device requests stay editable until the order is paid (a refunded order counts as unpaid); the rest is locked after approval. */
export function canEditDeviceRequests(application: StoredOnboardingApplication, latestPayment: LatestPayment): boolean {
  if (isApplicationEditable(application)) return true;
  return application.status === 'approved' && application.stage === 'payment' && latestPayment?.status !== 'paid';
}

export function assertDeviceRequestsEditable(application: StoredOnboardingApplication, latestPayment: LatestPayment): void {
  if (!canEditDeviceRequests(application, latestPayment)) throw new ApplicationNotEditableError(application.status);
}

/** Open until the stage moves past payment, or a paid payment exists (the stage write can lag). */
export function isBillingEmailChangeable(
  application: StoredOnboardingApplication,
  latestPayment: LatestPayment,
): boolean {
  if (latestPayment?.status === 'paid') return false;
  return isApplicationEditable(application) || application.stage === 'payment';
}

export function assertBillingEmailChangeable(
  application: StoredOnboardingApplication,
  latestPayment: LatestPayment,
): void {
  if (!isBillingEmailChangeable(application, latestPayment)) {
    throw new ApplicationNotEditableError(application.status);
  }
}

export function assertVerificationChannelOpen(
  application: StoredOnboardingApplication,
  channel: OnboardingVerificationChannel,
  latestPayment: LatestPayment,
): void {
  if (channel === 'billing_email') {
    assertBillingEmailChangeable(application, latestPayment);
    return;
  }
  assertApplicationEditable(application);
}

export function requiredDocumentTypes(
  applicantType: OnboardingApplicantType,
  returningCustomer = false,
): readonly OnboardingDocumentType[] {
  return returningCustomer ? RETURNING_CUSTOMER_DOCUMENTS : REQUIRED_DOCUMENTS_BY_APPLICANT_TYPE[applicantType];
}

/** What the applicant may upload, required or not. */
export function acceptedDocumentTypes(
  applicantType: OnboardingApplicantType,
): readonly OnboardingDocumentType[] {
  return ACCEPTED_DOCUMENTS_BY_APPLICANT_TYPE[applicantType];
}

export function isPerVehicleDocument(type: OnboardingDocumentType): type is VehicleDocumentType {
  return (PER_VEHICLE_DOCUMENT_TYPES as readonly OnboardingDocumentType[]).includes(type);
}

export function missingDocumentTypes(
  applicantType: OnboardingApplicantType,
  documents: StoredOnboardingApplicationDocument[],
  returningCustomer = false,
): OnboardingDocumentType[] {
  const present = new Set(documents.map((document) => document.documentType));
  return requiredDocumentTypes(applicantType, returningCustomer).filter(
    (type) => !present.has(type),
  );
}

/** Vehicles still waiting on a per-vehicle document, so the applicant is told which one is short. */
export function vehiclesMissingDocuments(
  applicantType: OnboardingApplicantType,
  vehicles: StoredOnboardingApplicationVehicle[],
  documents: StoredOnboardingApplicationDocument[],
  returningCustomer = false,
): { vehicleId: string; registrationNumber: string; documentType: OnboardingDocumentType }[] {
  // A returning customer owes only the request letter; a vehicle added one at a time still brings its papers.
  if (returningCustomer) return [];
  const held = new Set(
    documents
      .filter((document) => document.vehicleId !== null)
      .map((document) => `${document.vehicleId}:${document.documentType}`),
  );

  return vehicles.flatMap((vehicle) =>
    PER_VEHICLE_DOCUMENT_TYPES
      .filter((type) => !held.has(`${vehicle.id}:${type}`))
      .map((documentType) => ({
        vehicleId: vehicle.id,
        registrationNumber: vehicle.registrationNumber,
        documentType,
      })),
  );
}

/** Every device is fitted to one vehicle, so devices cannot outnumber vehicles. */
export function requestedDeviceCount(
  requests: StoredOnboardingDeviceRequest[],
): number {
  return requests.reduce((total, request) => total + request.quantity, 0);
}

export function applicationDocumentKey(
  applicationId: string,
  documentType: OnboardingDocumentType,
  extension: string,
): string {
  return `auth/onboarding-applications/${applicationId}/${documentType}-${randomBytes(8).toString('hex')}${extension}`;
}

export function toApplicationView(
  application: StoredOnboardingApplication,
  documents: StoredOnboardingApplicationDocument[],
  vehicles: StoredOnboardingApplicationVehicle[] = [],
  deviceRequests: StoredOnboardingDeviceRequest[] = [],
) {
  return {
    id: application.id,
    reference: application.reference,
    applicantType: application.applicantType,
    status: application.status,
    stage: application.stage,
    organization: {
      organizationName: application.organizationName,
      businessEmail: application.businessEmail,
      organizationPhone: application.organizationPhone,
      streetAddress: application.streetAddress,
      lga: application.lga ?? null,
      city: application.city,
      state: application.state,
    },
    contact: {
      fullName: application.contactFullName,
      role: application.contactRole,
      firstName: application.contactFirstName ?? null,
      middleName: application.contactMiddleName ?? null,
      lastName: application.contactLastName ?? null,
    },
    m2mPlanCode: application.m2mPlanCode,
    billingCycle: application.billingCycle,
    telecomMaster: {
      numberType: application.telecomMasterNumberType ?? null,
      msisdn: application.telecomMasterMsisdn ?? null,
    },
    registry: {
      rcNumber: application.rcNumber,
      taxIdentificationNumber: application.taxIdentificationNumber,
      identificationType: application.identificationType,
      identificationNumber: application.identificationNumber,
    },
    vehicles: vehicles.map((vehicle) => ({
      id: vehicle.id,
      registrationNumber: vehicle.registrationNumber,
      vehicleType: vehicle.vehicleType,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      engineNumber: vehicle.engineNumber,
      chassisNumber: vehicle.chassisNumber,
      color: vehicle.color,
      engineCapacity: vehicle.engineCapacity,
      odometerReading: vehicle.odometerReading,
      purchaseType: vehicle.purchaseType,
      purchaseTypeOther: vehicle.purchaseTypeOther,
    })),
    deviceRequests: deviceRequests.map((request) => ({
      id: request.id,
      quantity: request.quantity,
      useCase: request.useCase,
      deviceModelId: request.deviceModelId ?? null,
      notes: request.notes,
    })),
    requestedDevices: requestedDeviceCount(deviceRequests),
    verification: {
      emailVerified: application.emailVerifiedAt !== null,
      phoneVerified: application.phoneVerifiedAt !== null,
    },
    documents: documents.map((document) => ({
      id: document.id,
      vehicleId: document.vehicleId,
      documentType: document.documentType,
      documentName: document.documentName,
      fileSize: document.fileSize,
      status: document.status,
      rejectionReason: document.rejectionReason,
      uploadedAt: document.createdAt.toISOString(),
    })),
    missingDocuments: missingDocumentTypes(application.applicantType, documents, application.returningCustomer),
    vehiclesMissingDocuments: vehiclesMissingDocuments(
      application.applicantType,
      vehicles,
      documents,
      application.returningCustomer,
    ),
    returningCustomer: application.returningCustomer ?? false,
    fulfilment: application.fulfilment ?? null,
    decisionReason: application.decisionReason,
    submittedAt: application.submittedAt?.toISOString() ?? null,
    createdAt: application.createdAt.toISOString(),
  };
}
