import type { BillingCycle } from './billing-cycle';
import { KYC_DOCUMENT_TYPES } from '@auth/kyc';

export const ONBOARDING_APPLICANT_TYPES = [
  'enterprise',
  'owner_operator',
] as const;
export type OnboardingApplicantType =
  (typeof ONBOARDING_APPLICANT_TYPES)[number];

/** One list: re-exported so extraction and validation cannot drift apart. */
export const ONBOARDING_DOCUMENT_TYPES = KYC_DOCUMENT_TYPES;
export type OnboardingDocumentType =
  (typeof ONBOARDING_DOCUMENT_TYPES)[number];

export const SYSTEM_GENERATED_DOCUMENT_TYPES: readonly OnboardingDocumentType[] =
  ['signed_indemnity_form'];

export const UPLOADABLE_DOCUMENT_TYPES: readonly OnboardingDocumentType[] =
  ONBOARDING_DOCUMENT_TYPES.filter(
    (type) => !SYSTEM_GENERATED_DOCUMENT_TYPES.includes(type),
  );

// The two applicant types submit different paperwork. One map keyed by type is
// what stops the submit gate drifting from the upload screen.
export const REQUIRED_DOCUMENTS_BY_APPLICANT_TYPE: Record<
  OnboardingApplicantType,
  readonly OnboardingDocumentType[]
> = {
  enterprise: [
    'customer_request_letter',
    'cac_document',
    'tax_certificate_or_tin',
    'signature_card',
    'utility_bill',
    'identification_card',
  ],
  owner_operator: ['customer_request_letter', 'identification_card'],
};

/** An existing MTN customer owes only the request letter, whatever their type. */
export const RETURNING_CUSTOMER_DOCUMENTS: readonly OnboardingDocumentType[] = ['customer_request_letter'];

/**
 * What an applicant may upload: everything required plus proof of ownership
 * and vehicle licences, which are no longer required but still reviewed when given.
 */
export const ACCEPTED_DOCUMENTS_BY_APPLICANT_TYPE: Record<
  OnboardingApplicantType,
  readonly OnboardingDocumentType[]
> = {
  enterprise: [...REQUIRED_DOCUMENTS_BY_APPLICANT_TYPE.enterprise, 'proof_of_ownership', 'vehicle_license'],
  owner_operator: [...REQUIRED_DOCUMENTS_BY_APPLICANT_TYPE.owner_operator, 'proof_of_ownership', 'vehicle_license'],
};

/**
 * Document types supplied once per vehicle rather than once per application.
 * A licence belongs to a vehicle, so the submit gate counts them against the
 * vehicles on the application, not against a single slot.
 */
export const PER_VEHICLE_DOCUMENT_TYPES: readonly OnboardingDocumentType[] = [
  'vehicle_license',
];

export type OnboardingFulfilment =
  | { method: 'pickup'; pickupLocationId: string }
  | { method: 'delivery'; deliveryStreet: string; deliveryCity: string; deliveryState: string };

export const ONBOARDING_IDENTIFICATION_TYPES = [
  'nin',
  'drivers_licence',
  'passport',
  'voters_card',
] as const;
export type OnboardingIdentificationType =
  (typeof ONBOARDING_IDENTIFICATION_TYPES)[number];

import type { OnboardingStage } from './onboarding-stage';

export const ONBOARDING_APPLICATION_STATUSES = [
  'draft',
  'submitted',
  'under_review',
  'changes_requested',
  'approved',
  'rejected',
] as const;
export type OnboardingApplicationStatus =
  (typeof ONBOARDING_APPLICATION_STATUSES)[number];

export const ONBOARDING_DOCUMENT_STATUSES = [
  'pending',
  'approved',
  'rejected',
] as const;
export type OnboardingDocumentStatus =
  (typeof ONBOARDING_DOCUMENT_STATUSES)[number];

// The billing address is verified the same way as the business one, through
// the same codes table, because it is the same problem: an address nobody
// proved reaches the customer.
export const ONBOARDING_VERIFICATION_CHANNELS = [
  'email',
  'sms',
  'billing_email',
] as const;
export type OnboardingVerificationChannel =
  (typeof ONBOARDING_VERIFICATION_CHANNELS)[number];

export type StoredOnboardingApplication = {
  id: string;
  reference: string;
  tokenHash: string;
  /** The token the payment email replaced, so a wizard already open in a browser keeps working. */
  previousTokenHash?: string | null;
  applicantType: OnboardingApplicantType;
  organizationName: string;
  businessEmail: string;
  organizationPhone: string;
  contactFullName: string;
  /** Owner operators who applied with the name by role; null on older applications and enterprises. */
  contactFirstName?: string | null;
  contactMiddleName?: string | null;
  contactLastName?: string | null;
  contactRole: string | null;
  streetAddress: string;
  /** Null on applications saved before the LGA had its own field, when `city` held it. */
  lga?: string | null;
  city: string;
  state: string;
  /**
   * Registry identifiers the automated checks run against. They are optional
   * because the application form does not yet collect them; an application
   * without them cannot be decided automatically and falls to manual review.
   */
  rcNumber: string | null;
  taxIdentificationNumber: string | null;
  identificationType: OnboardingIdentificationType | null;
  identificationNumber: string | null;
  /** The M2M licence the applicant chose, priced per device at payment. */
  m2mPlanCode: string | null;
  /** Monthly or annual; sets the order price, licence period length and renewals. */
  billingCycle: BillingCycle;
  /** Telecom Master: reuse an MTN number ('existing') or have MTN allocate one ('new'). */
  telecomMasterNumberType?: 'existing' | 'new' | null;
  /** Only with 'existing'; 234XXXXXXXXXX like telecom_master_requests.msisdn. */
  telecomMasterMsisdn?: string | null;
  /** Where the invoice and receipt go. Verified before any money moves. */
  billingEmail: string | null;
  billingEmailVerifiedAt: Date | null;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  status: OnboardingApplicationStatus;
  /** How far along the onboarding is, separate from what was decided. */
  stage: OnboardingStage;
  submittedAt: Date | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  decisionReason: string | null;
  tenantId: string | null;
  /**
   * What happened to the setup link the last time it was sent.
   *
   * `sent` means the mail transport accepted it, which is not the same as the
   * recipient receiving it — there is no bounce feedback, so a link that is
   * accepted and then rejected downstream still reads as sent.
   */
  setupLinkStatus: OnboardingSetupLinkStatus | null;
  setupLinkSentAt: Date | null;
  setupLinkError: string | null;
  setupLinkAttempts: number;
  /** When the applicant was emailed that payment is open; set only once the mail was accepted. */
  paymentNotifiedAt?: Date | null;
  /** Why the last payment-open mail failed; cleared on success. */
  paymentNoticeError?: string | null;
  paymentNoticeAttempts?: number;
  paymentNoticeAttemptedAt?: Date | null;
  /** An existing MTN customer: required documents shrink to the request letter. */
  returningCustomer?: boolean;
  /** How the requested devices reach the applicant; null until chosen. */
  fulfilment?: OnboardingFulfilment | null;
  createdAt: Date;
  updatedAt: Date;
};

export const ONBOARDING_SETUP_LINK_STATUSES = ['sent', 'failed'] as const;
export type OnboardingSetupLinkStatus =
  (typeof ONBOARDING_SETUP_LINK_STATUSES)[number];

export const ONBOARDING_VEHICLE_TYPES = [
  'truck',
  'van',
  'bus',
  'car',
  'suv',
  'trailer',
  'motorcycle',
  'tricycle',
] as const;
export type OnboardingVehicleType = (typeof ONBOARDING_VEHICLE_TYPES)[number];

export const ONBOARDING_VEHICLE_PURCHASE_TYPES = [
  'outright',
  'lease',
  'hire_purchase',
  'financed',
  'other',
] as const;
export type OnboardingVehiclePurchaseType =
  (typeof ONBOARDING_VEHICLE_PURCHASE_TYPES)[number];

export type StoredOnboardingApplicationVehicle = {
  id: string;
  applicationId: string;
  registrationNumber: string;
  vehicleType: OnboardingVehicleType;
  make: string;
  model: string;
  year: number | null;
  engineNumber: string | null;
  chassisNumber: string | null;
  color: string | null;
  engineCapacity: string | null;
  odometerReading: number | null;
  purchaseType: OnboardingVehiclePurchaseType | null;
  /** Free text, required only when purchaseType is `other`. */
  purchaseTypeOther: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredOnboardingDeviceRequest = {
  id: string;
  applicationId: string;
  quantity: number;
  useCase: string;
  notes: string | null;
  /** The stock amount the applicant explicitly accepted when inventory was short. */
  confirmedAvailableQuantity?: number | null;
  deviceModelId?: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredOnboardingApplicationDocument = {
  id: string;
  applicationId: string;
  /** Set for per-vehicle document types, null for application-wide ones. */
  vehicleId: string | null;
  // Set when the application is approved. The bytes never move out of the
  // platform's own prefix, so this column is what says whose document it is.
  tenantId: string | null;
  documentType: OnboardingDocumentType;
  documentName: string;
  fileKey: string;
  /** SHA-256 of the stored bytes, used to spot the same file twice. */
  fileHash: string | null;
  fileSize: number;
  mimeType: string;
  status: OnboardingDocumentStatus;
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredOnboardingVerificationCode = {
  id: string;
  applicationId: string;
  channel: OnboardingVerificationChannel;
  codeHash: string;
  destination: string;
  attempts: number;
  consumedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
};

/** Counts for the review queue: a period on the submission date (else creation), optionally leaving one applicant type out. */
export type OnboardingReviewCountFilters = {
  excludeApplicantType?: OnboardingApplicantType;
  from?: Date;
  to?: Date;
};

export type OnboardingApplicationQueueFilters = {
  status?: OnboardingApplicationStatus;
  applicantType?: OnboardingApplicantType;
  search?: string;
  page?: number;
  limit?: number;
};

export interface OnboardingApplicationRepository {
  save(application: StoredOnboardingApplication): Promise<void>;
  findById(id: string): Promise<StoredOnboardingApplication | null>;
  /** The tenant's most recent application, for the signed-in customer's own view. */
  findLatestByTenantId(
    tenantId: string,
  ): Promise<StoredOnboardingApplication | null>;
  findByReference(
    reference: string,
  ): Promise<StoredOnboardingApplication | null>;
  findLiveByBusinessEmail(
    businessEmail: string,
  ): Promise<StoredOnboardingApplication | null>;
  /** The review queue, newest first, drafts included so staff see an onboarding from its first save. */
  /** Non-draft applications per status. */
  countForReview(filters: OnboardingReviewCountFilters): Promise<Partial<Record<OnboardingApplicationStatus, number>>>;
  findForReview(filters?: OnboardingApplicationQueueFilters): Promise<{
    items: StoredOnboardingApplication[];
    total: number;
  }>;
  /**
   * Applications the applicant walked away from: still theirs to edit, and not
   * touched since `lastActivityBefore`. Batched, because a sweep that loads
   * every abandoned application at once is the one that falls over first.
   */
  findAbandoned(
    lastActivityBefore: Date,
    limit: number,
  ): Promise<StoredOnboardingApplication[]>;
  /** Approved applications waiting at a stage, oldest first; the sweeps' work list. */
  findApprovedAtStage(
    stage: OnboardingStage,
    limit: number,
  ): Promise<StoredOnboardingApplication[]>;
  /** Submitted applications old enough that their verification should already exist. */
  findSubmittedBefore(
    submittedBefore: Date,
    limit: number,
  ): Promise<StoredOnboardingApplication[]>;
  /** Installation-stage applications whose last setup email failed before `attemptedBefore`. */
  findSetupLinkFailed(
    attemptedBefore: Date,
    limit: number,
  ): Promise<StoredOnboardingApplication[]>;
  /** Approved applications at payment whose payment-open email has not gone out and has failed fewer than `maxAttempts` times. */
  findPaymentNoticePending(maxAttempts: number, limit: number): Promise<StoredOnboardingApplication[]>;
  /** Takes the right to send a payment mail now; false when another attempt began after `notBefore`. */
  claimPaymentNoticeAttempt(id: string, at: Date, notBefore: Date): Promise<boolean>;
  /** The mail was accepted: stores the token it carried and marks the notice sent. */
  completePaymentNotice(id: string, tokenHash: string, at: Date): Promise<void>;
  /** The mail was not accepted: keeps why and counts the attempt; returns the attempts so far. */
  recordPaymentNoticeFailure(id: string, error: string): Promise<number>;
  /** Moves the status only while it is still one of `from`; false when another writer moved it first. */
  transitionStatus(
    id: string,
    from: readonly OnboardingApplicationStatus[],
    to: OnboardingApplicationStatus,
    at: Date,
  ): Promise<boolean>;
  /** Replaces the applicant token alone, leaving every other field as it is. */
  replaceTokenHash(id: string, tokenHash: string): Promise<void>;
  /** Sets `updatedAt` alone, so a concurrent write to another column is never overwritten. */
  touch(id: string, at: Date): Promise<void>;
  /** Removes the application and everything filed against it. */
  deleteApplication(id: string): Promise<void>;

  saveVehicle(vehicle: StoredOnboardingApplicationVehicle): Promise<void>;
  findVehicleById(
    id: string,
  ): Promise<StoredOnboardingApplicationVehicle | null>;
  findVehiclesByApplicationId(
    applicationId: string,
  ): Promise<StoredOnboardingApplicationVehicle[]>;
  findVehicleByRegistration(
    applicationId: string,
    registrationNumber: string,
  ): Promise<StoredOnboardingApplicationVehicle | null>;
  deleteVehicle(id: string): Promise<void>;

  saveDeviceRequest(request: StoredOnboardingDeviceRequest): Promise<void>;
  findDeviceRequestById(
    id: string,
  ): Promise<StoredOnboardingDeviceRequest | null>;
  findDeviceRequestsByApplicationId(
    applicationId: string,
  ): Promise<StoredOnboardingDeviceRequest[]>;
  deleteDeviceRequest(id: string): Promise<void>;

  saveDocument(document: StoredOnboardingApplicationDocument): Promise<void>;
  findDocumentById(
    id: string,
  ): Promise<StoredOnboardingApplicationDocument | null>;
  findDocumentsByApplicationId(
    applicationId: string,
  ): Promise<StoredOnboardingApplicationDocument[]>;
  findDocumentsByTenantId(
    tenantId: string,
  ): Promise<StoredOnboardingApplicationDocument[]>;
  /** Document, vehicle and requested-device counts per application, for a list page. */
  countsByApplicationIds(ids: string[]): Promise<Map<string, ApplicationCounts>>;
  assignDocumentsToTenant(
    applicationId: string,
    tenantId: string,
  ): Promise<void>;
  deleteDocument(id: string): Promise<void>;

  saveVerificationCode(
    code: StoredOnboardingVerificationCode,
  ): Promise<void>;
  findActiveVerificationCode(
    applicationId: string,
    channel: OnboardingVerificationChannel,
  ): Promise<StoredOnboardingVerificationCode | null>;
  /** The newest code sent, whether or not it has since been used up. */
  findLatestVerificationCode(
    applicationId: string,
    channel: OnboardingVerificationChannel,
  ): Promise<StoredOnboardingVerificationCode | null>;
  countRecentVerificationCodes(
    applicationId: string,
    channel: OnboardingVerificationChannel,
    since: Date,
  ): Promise<number>;
  invalidateVerificationCodes(
    applicationId: string,
    channel: OnboardingVerificationChannel,
  ): Promise<void>;
}

export type ApplicationCounts = { documents: number; vehicles: number; devices: number };

export const ONBOARDING_APPLICATION_REPOSITORY = Symbol(
  'ONBOARDING_APPLICATION_REPOSITORY',
);

/**
 * A draft is still the applicant's, so the review queue leaves it out unless
 * the reviewer asks for drafts by status.
 */
export function inReviewQueue(
  status: OnboardingApplicationStatus,
  wanted?: OnboardingApplicationStatus,
): boolean {
  return wanted ? status === wanted : true;
}
