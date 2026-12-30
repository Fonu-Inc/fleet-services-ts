import { normalizePlate, personNamesMatch, type KybCheckResult } from '@auth/kyc';
import type {
  OnboardingApplicantType,
  StoredOnboardingApplication,
  StoredOnboardingApplicationVehicle,
  VehicleDocumentType,
} from './onboarding-application.repository';
import { OnboardingValidationError } from './onboarding-application.validation';
import { normalizeCompanyName } from './company-name-match';
import type { IdCheckVerifier } from './owner-operator-id-check';

export const VEHICLE_CHECK_REASONS = [
  'reader_unavailable',
  'unreadable',
  'plate_mismatch',
  'details_mismatch',
  'owner_mismatch',
  'expired',
  'registry_mismatch',
  'registry_not_found',
  'provider_unavailable',
  'registry_unsupported',
] as const;
export type VehicleCheckReason = (typeof VEHICLE_CHECK_REASONS)[number];

export const VEHICLE_CHECK_STEPS = ['ocr', 'details_match', 'owner_match', 'expiry', 'registry'] as const;
export type VehicleCheckStepName = (typeof VEHICLE_CHECK_STEPS)[number];

export type VehicleCheckStep = {
  step: VehicleCheckStepName;
  verdict: 'passed' | 'failed' | 'unavailable' | 'skipped';
  summary: string;
  provider: string | null;
};

export type VehicleCheckOutcome = 'passed' | 'failed' | 'review';

/** The typed details a mismatch can name, in the order the applicant reads them. */
export const VEHICLE_DETAIL_FIELDS = ['make', 'model', 'chassis_number', 'engine_number', 'color'] as const;
export type VehicleDetailField = (typeof VEHICLE_DETAIL_FIELDS)[number];

/** What was typed against what the paper reads, for one disagreeing detail. */
export type VehicleDetailMismatch = { field: VehicleDetailField; entered: string; read: string };

export const VEHICLE_DOCUMENT_NAME: Record<VehicleDocumentType, string> = {
  vehicle_license: 'vehicle licence',
  proof_of_ownership: 'proof of ownership',
  roadworthiness_certificate: 'roadworthiness certificate',
};

/** Only the proof of ownership names an owner worth comparing, and only a person's: company vehicles are often registered to people. */
export function comparesOwner(applicantType: OnboardingApplicantType, documentType: VehicleDocumentType): boolean {
  return applicantType === 'owner_operator' && documentType === 'proof_of_ownership';
}

/** The registry is asked once per vehicle, on the proof of ownership. */
export function asksRegistry(documentType: VehicleDocumentType): boolean {
  return documentType === 'proof_of_ownership';
}

/** A proof of ownership does not expire; the licence and the roadworthiness certificate do. */
export function checksExpiry(documentType: VehicleDocumentType): boolean {
  return documentType !== 'proof_of_ownership';
}

/** One vehicle document upload and what the checks made of it. */
export type StoredVehicleCheck = {
  id: string;
  /** Null when the tenant has no onboarding application. */
  applicationId: string | null;
  vehicleId: string;
  documentId: string;
  documentType: VehicleDocumentType;
  applicationReference: string;
  applicantType: OnboardingApplicantType;
  outcome: VehicleCheckOutcome;
  reason: VehicleCheckReason | null;
  /** Reviewer-facing; the applicant gets `vehicleCheckMessage`. */
  summary: string;
  mismatchedFields: VehicleDetailField[];
  mismatches?: VehicleDetailMismatch[];
  /** Set on papers filed for a vehicle added in the app; `vehicleId` is then the fleet vehicle. */
  tenantId?: string | null;
  fileHash?: string | null;
  /** What was typed, normalised, when the check ran. */
  registrationNumber: string;
  make: string;
  model: string;
  chassisNumber: string | null;
  engineNumber: string | null;
  /** The contact's name for an owner operator, the organisation's for an enterprise; compared only where `comparesOwner`. */
  expectedOwner: string;
  licencePlate: string | null;
  licenceMake: string | null;
  licenceModel: string | null;
  licenceOwner: string | null;
  licenceExpiry: string | null;
  registryOwner: string | null;
  provider: string | null;
  steps: VehicleCheckStep[];
  fileKey: string | null;
  fileName: string | null;
  mimeType: string | null;
  applicantName: string;
  email: string;
  phone: string;
  verifiedBy: IdCheckVerifier | null;
  verifiedAt: Date | null;
  createdAt: Date;
};

const DETAIL_LABEL: Record<VehicleDetailField, string> = {
  make: 'make',
  model: 'model',
  chassis_number: 'chassis number',
  engine_number: 'engine number',
  color: 'colour',
};

function listed(fields: VehicleDetailField[]): string {
  const labels = fields.map((field) => DETAIL_LABEL[field]);
  if (labels.length <= 1) return labels[0] ?? 'details';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

export const VEHICLE_CHECK_MESSAGES = {
  passed: 'Vehicle confirmed.',
} as const;

const DOCUMENT_ARTICLE: Record<VehicleDocumentType, string> = {
  vehicle_license: 'the licence',
  proof_of_ownership: 'the proof of ownership',
  roadworthiness_certificate: 'the roadworthiness certificate',
};

/** What the applicant is told about one attempt. */
export function vehicleCheckMessage(
  check: Pick<StoredVehicleCheck, 'reason' | 'mismatchedFields' | 'applicantType' | 'licenceExpiry' | 'documentType' | 'mismatches'>,
): string {
  const name = VEHICLE_DOCUMENT_NAME[check.documentType];
  const again = `upload ${DOCUMENT_ARTICLE[check.documentType]} for this vehicle`;
  switch (check.reason) {
    case null:
      return VEHICLE_CHECK_MESSAGES.passed;
    case 'unreadable':
      return `We couldn't read your ${name} clearly. Upload a sharper scan or photo.`;
    case 'reader_unavailable':
    case 'provider_unavailable':
      return `We couldn't check your ${name} right now. Try again shortly.`;
    case 'plate_mismatch':
      return `The registration number on your ${name} doesn't match the one you entered. Check the registration number, or ${again}.`;
    case 'details_mismatch': {
      if (check.mismatches?.length) {
        const lines = check.mismatches.map((m) => `${capitalised(DETAIL_LABEL[m.field])} "${m.entered}" was entered, your ${name} reads "${m.read}".`);
        return `${lines.join(' ')} Correct the vehicle details, or ${again}.`;
      }
      const fields = check.mismatchedFields;
      const verb = fields.length > 1 ? "don't" : "doesn't";
      return `The ${listed(fields)} on your ${name} ${verb} match what you entered. Correct the vehicle details, or ${again}.`;
    }
    case 'owner_mismatch':
      return `The owner's name on your ${name} doesn't match the name on your application.`;
    case 'expired':
      return `Your ${name} expired${check.licenceExpiry ? ` on ${formatDate(check.licenceExpiry)}` : ''}. Renew it and upload the current one.`;
    case 'registry_mismatch':
      return "The vehicle registry's record for this registration number doesn't match your application. Check the registration number and the vehicle details.";
    case 'registry_not_found':
      return "We couldn't find this registration number in the vehicle registry. Check the registration number you entered.";
    case 'registry_unsupported':
      return `We read your ${name} and the details match. The vehicle registry can't be checked automatically right now, so our team will verify it. You can continue once it's verified.`;
  }
}

/** Shown at submit for a vehicle document that has not cleared. */
export function vehicleSubmitMessage(check: StoredVehicleCheck, registrationNumber: string): string {
  const name = VEHICLE_DOCUMENT_NAME[check.documentType];
  return check.outcome === 'review'
    ? `Our team is still verifying the ${name} for ${registrationNumber}. You can submit once it's verified.`
    : `The ${name} for ${registrationNumber} hasn't passed verification. Correct the vehicle details or upload it again before you submit.`;
}

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export const VEHICLE_CHECK_REASON_LABEL: Record<VehicleCheckReason, string> = {
  reader_unavailable: 'Document reader unavailable',
  unreadable: 'Document unreadable',
  plate_mismatch: 'Registration number on the document does not match',
  details_mismatch: 'Vehicle details on the document do not match',
  owner_mismatch: 'Owner on the document does not match the applicant',
  expired: 'Document expired',
  registry_mismatch: 'Vehicle registry record does not match',
  registry_not_found: 'Registration number not found at the registry',
  provider_unavailable: 'Verification provider unavailable',
  registry_unsupported: 'No registry checks vehicle registrations',
};

export const VEHICLE_CHECK_STEP_LABEL: Record<VehicleCheckStepName, string> = {
  ocr: 'Document read',
  details_match: 'Vehicle details',
  owner_match: 'Owner on the document',
  expiry: 'Expiry',
  registry: 'Vehicle registry',
};

/** Whose name the proof of ownership and the registry must carry, where `comparesOwner`. */
export function expectedVehicleOwner(
  application: Pick<StoredOnboardingApplication, 'applicantType' | 'contactFullName' | 'organizationName'>,
): string {
  return application.applicantType === 'owner_operator' ? application.contactFullName : application.organizationName;
}

export function vehicleOwnerMatches(applicantType: OnboardingApplicantType, expected: string, actual: string | null): boolean {
  if (actual === null) return false;
  return applicantType === 'owner_operator' ? personNamesMatch(expected, actual) : registeredCompanyMatches(expected, actual);
}

const LEGAL_WORD: Record<string, string> = { ltd: 'limited', co: 'company', nig: 'nigeria', intl: 'international', ent: 'enterprises' };

/** Word for word like the indemnity check, except licences and registries abbreviate legal words (LTD, CO, NIG). */
function registeredCompanyMatches(expected: string, actual: string): boolean {
  const canon = (name: string) => normalizeCompanyName(name).split(' ').map((w) => LEGAL_WORD[w] ?? w).join(' ');
  const a = canon(expected);
  return a !== '' && a === canon(actual);
}

/** Passed, or let through by an admin, for the plate and owner the application still has. */
export function vehicleCleared(
  check: StoredVehicleCheck | null,
  vehicle: Pick<StoredOnboardingApplicationVehicle, 'registrationNumber'>,
  application: Pick<StoredOnboardingApplication, 'applicantType' | 'contactFullName' | 'organizationName'>,
): boolean {
  if (!check) return false;
  if (check.outcome !== 'passed' && !check.verifiedAt) return false;
  if (normalizePlate(check.registrationNumber) !== normalizePlate(vehicle.registrationNumber)) return false;
  return !comparesOwner(application.applicantType, check.documentType) ||
    vehicleOwnerMatches(application.applicantType, check.expectedOwner, expectedVehicleOwner(application));
}

export type VehicleCheckState = { vehicleId: string; state: 'cleared' | 'not_cleared'; check: StoredVehicleCheck };

type CheckedApplication = Pick<StoredOnboardingApplication, 'id' | 'applicantType' | 'contactFullName' | 'organizationName'>;

/** Every vehicle document's standing upload-time check; documents never checked are left out. */
export async function vehicleDocumentChecks(
  checks: VehicleCheckRepository | undefined,
  application: CheckedApplication,
  vehicles: readonly StoredOnboardingApplicationVehicle[],
): Promise<VehicleCheckState[]> {
  if (!checks || vehicles.length === 0) return [];
  const byVehicle = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));
  return (await checks.latestPerDocument(application.id)).flatMap((check) => {
    const vehicle = byVehicle.get(check.vehicleId);
    if (!vehicle) return [];
    return [{ vehicleId: vehicle.id, state: vehicleCleared(check, vehicle, application) ? 'cleared' as const : 'not_cleared' as const, check }];
  });
}

/** Each vehicle's registry evidence: its proof of ownership check, or a licence check from before the registry moved there. */
export async function vehicleChecksAtUpload(
  checks: VehicleCheckRepository | undefined,
  application: CheckedApplication,
  vehicles: readonly StoredOnboardingApplicationVehicle[],
): Promise<VehicleCheckState[]> {
  const all = await vehicleDocumentChecks(checks, application, vehicles);
  return vehicles.flatMap((vehicle) => {
    const mine = all.filter((entry) => entry.vehicleId === vehicle.id);
    const found = mine.find((entry) => asksRegistry(entry.check.documentType)) ??
      mine.find((entry) => entry.check.steps.some((step) => step.step === 'registry'));
    return found ? [found] : [];
  });
}

/** The upload-time vehicle check in the engine's vocabulary, for the reviewer's evidence and the decision. */
export function vehicleResultOf(check: StoredVehicleCheck): KybCheckResult {
  const name = VEHICLE_DOCUMENT_NAME[check.documentType];
  return {
    check: 'vehicle_registration',
    verdict: 'match',
    reference: check.registrationNumber,
    summary: check.verifiedAt
      ? `Verified by ${check.verifiedBy?.email ?? 'an admin'} after the ${name} upload check ${check.outcome === 'review' ? 'asked for a manual review' : 'failed'}: ${check.summary}`
      : `Checked when the ${name} was uploaded: the document, the application and the registry agree.`,
    fields: [],
    provider: check.provider ?? 'none',
    checkedAt: check.verifiedAt ?? check.createdAt,
  };
}

export type ApplicantVehicleCheckVerdict = 'passed' | 'failed' | 'unavailable' | 'review' | 'not_run';

/** What the applicant is told: verdicts per step and the message, never registry names or numbers. */
export function applicantVehicleCheck(check: StoredVehicleCheck) {
  const verdictOf = (names: VehicleCheckStepName[]): ApplicantVehicleCheckVerdict => {
    const found = check.steps.filter((entry) => names.includes(entry.step) && entry.verdict !== 'skipped');
    if (found.length === 0) return 'not_run';
    if (found.some((entry) => entry.verdict === 'failed')) return 'failed';
    if (found.some((entry) => entry.verdict === 'unavailable')) return 'unavailable';
    return 'passed';
  };
  const registry = verdictOf(['registry']);
  return {
    vehicleId: check.vehicleId,
    documentType: check.documentType,
    outcome: check.outcome,
    reason: check.reason,
    message: vehicleCheckMessage(check),
    mismatchedFields: check.mismatchedFields,
    steps: {
      read: verdictOf(['ocr']),
      details: verdictOf(['details_match', 'owner_match', 'expiry']),
      registry: check.outcome === 'review' && registry !== 'not_run' ? ('review' as const) : registry,
    },
  };
}

export type ApplicantVehicleCheck = ReturnType<typeof applicantVehicleCheck>;

export interface VehicleCheckRepository {
  save(check: StoredVehicleCheck): Promise<void>;
  findById(id: string): Promise<StoredVehicleCheck | null>;
  latestForDocument(vehicleId: string, documentType: VehicleDocumentType): Promise<StoredVehicleCheck | null>;
  /** The newest attempt for each vehicle and document type. */
  latestPerDocument(applicationId: string): Promise<StoredVehicleCheck[]>;
  /** Newest first. */
  attemptsForApplication(applicationId: string): Promise<StoredVehicleCheck[]>;
  /** Newest first: the papers of a tenant with no onboarding application. */
  attemptsForTenant(tenantId: string): Promise<StoredVehicleCheck[]>;
  /** The newest attempt per paper of each vehicle the tenant added in the app. */
  latestForTenantVehicles(tenantId: string, vehicleIds: readonly string[]): Promise<StoredVehicleCheck[]>;
  /** Whether a file with this hash was filed for anyone but this tenant. */
  fileUsedOutsideTenant(fileHash: string, tenantId: string): Promise<boolean>;
  /** The newest passed check of each paper of one vehicle that read an expiry. */
  latestPassedWithExpiry(vehicleId: string): Promise<StoredVehicleCheck[]>;
}

export const VEHICLE_CHECK_REPOSITORY = Symbol('VEHICLE_CHECK_REPOSITORY');

/** The upload refused a vehicle document; the applicant gets the step verdicts with the message. */
export class VehicleCheckRefusedError extends OnboardingValidationError {
  constructor(
    message: string,
    readonly vehicleCheck: ApplicantVehicleCheck,
    readonly unavailable: boolean,
    /** Every document checked in the same request, when a vehicle was added with all three. */
    readonly vehicleChecks?: ApplicantVehicleCheck[],
  ) {
    super(vehicleCheck.documentType, message);
    this.name = 'VehicleCheckRefusedError';
  }
}
