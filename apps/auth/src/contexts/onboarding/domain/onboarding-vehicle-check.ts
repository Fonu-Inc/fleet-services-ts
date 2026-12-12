import { normalizePlate, personNamesMatch, type KybCheckResult } from '@auth/kyc';
import type {
  OnboardingApplicantType,
  StoredOnboardingApplication,
  StoredOnboardingApplicationVehicle,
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
export const VEHICLE_DETAIL_FIELDS = ['make', 'model', 'chassis_number', 'engine_number'] as const;
export type VehicleDetailField = (typeof VEHICLE_DETAIL_FIELDS)[number];

/** One vehicle licence upload and what the checks made of it. */
export type StoredVehicleCheck = {
  id: string;
  applicationId: string;
  vehicleId: string;
  documentId: string;
  applicationReference: string;
  applicantType: OnboardingApplicantType;
  outcome: VehicleCheckOutcome;
  reason: VehicleCheckReason | null;
  /** Reviewer-facing; the applicant gets `vehicleCheckMessage`. */
  summary: string;
  mismatchedFields: VehicleDetailField[];
  /** What was typed, normalised, when the check ran. */
  registrationNumber: string;
  make: string;
  model: string;
  chassisNumber: string | null;
  engineNumber: string | null;
  /** The contact's name for an owner operator, the organisation's for an enterprise. */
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
};

function listed(fields: VehicleDetailField[]): string {
  const labels = fields.map((field) => DETAIL_LABEL[field]);
  if (labels.length <= 1) return labels[0] ?? 'details';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

export const VEHICLE_CHECK_MESSAGES = {
  unreadable: "We couldn't read your vehicle licence clearly. Upload a sharper scan or photo.",
  unavailable: "We couldn't check your vehicle licence right now. Try again shortly.",
  plate_mismatch:
    "The registration number on your vehicle licence doesn't match the one you entered. Check the registration number, or upload the licence for this vehicle.",
  owner_mismatch_owner_operator: "The owner's name on your vehicle licence doesn't match the name on your application.",
  owner_mismatch_enterprise: "The owner's name on your vehicle licence doesn't match your organisation's name.",
  registry_mismatch:
    "The vehicle registry's record for this registration number doesn't match your application. Check the registration number and the vehicle details.",
  registry_not_found:
    "We couldn't find this registration number in the vehicle registry. Check the registration number you entered.",
  registry_unsupported:
    "We read your vehicle licence and the details match. The vehicle registry can't be checked automatically right now, so our team will verify it. You can continue once it's verified.",
  passed: 'Vehicle confirmed.',
} as const;

/** What the applicant is told about one attempt. */
export function vehicleCheckMessage(
  check: Pick<StoredVehicleCheck, 'reason' | 'mismatchedFields' | 'applicantType' | 'licenceExpiry'>,
): string {
  switch (check.reason) {
    case null:
      return VEHICLE_CHECK_MESSAGES.passed;
    case 'unreadable':
      return VEHICLE_CHECK_MESSAGES.unreadable;
    case 'reader_unavailable':
    case 'provider_unavailable':
      return VEHICLE_CHECK_MESSAGES.unavailable;
    case 'plate_mismatch':
      return VEHICLE_CHECK_MESSAGES.plate_mismatch;
    case 'details_mismatch': {
      const fields = check.mismatchedFields;
      const verb = fields.length > 1 ? "don't" : "doesn't";
      return `The ${listed(fields)} on your vehicle licence ${verb} match what you entered. Correct the vehicle details, or upload the licence for this vehicle.`;
    }
    case 'owner_mismatch':
      return check.applicantType === 'enterprise'
        ? VEHICLE_CHECK_MESSAGES.owner_mismatch_enterprise
        : VEHICLE_CHECK_MESSAGES.owner_mismatch_owner_operator;
    case 'expired':
      return `Your vehicle licence expired${check.licenceExpiry ? ` on ${formatDate(check.licenceExpiry)}` : ''}. Renew it and upload the current licence.`;
    case 'registry_mismatch':
      return VEHICLE_CHECK_MESSAGES.registry_mismatch;
    case 'registry_not_found':
      return VEHICLE_CHECK_MESSAGES.registry_not_found;
    case 'registry_unsupported':
      return VEHICLE_CHECK_MESSAGES.registry_unsupported;
  }
}

/** Shown at submit for a vehicle whose licence has not cleared. */
export function vehicleSubmitMessage(check: StoredVehicleCheck, registrationNumber: string): string {
  return check.outcome === 'review'
    ? `Our team is still verifying the vehicle licence for ${registrationNumber}. You can submit once it's verified.`
    : `The vehicle licence for ${registrationNumber} hasn't passed verification. Correct the vehicle details or upload the licence again before you submit.`;
}

function formatDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export const VEHICLE_CHECK_REASON_LABEL: Record<VehicleCheckReason, string> = {
  reader_unavailable: 'Document reader unavailable',
  unreadable: 'Vehicle licence unreadable',
  plate_mismatch: 'Registration number on the licence does not match',
  details_mismatch: 'Vehicle details on the licence do not match',
  owner_mismatch: 'Owner on the licence does not match the applicant',
  expired: 'Vehicle licence expired',
  registry_mismatch: 'Vehicle registry record does not match',
  registry_not_found: 'Registration number not found at the registry',
  provider_unavailable: 'Verification provider unavailable',
  registry_unsupported: 'No registry checks vehicle registrations',
};

export const VEHICLE_CHECK_STEP_LABEL: Record<VehicleCheckStepName, string> = {
  ocr: 'Vehicle licence read',
  details_match: 'Vehicle details',
  owner_match: 'Owner on the licence',
  expiry: 'Licence expiry',
  registry: 'Vehicle registry',
};

/** Whose name the licence and the registry must carry. */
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
  return (
    normalizePlate(check.registrationNumber) === normalizePlate(vehicle.registrationNumber) &&
    vehicleOwnerMatches(application.applicantType, check.expectedOwner, expectedVehicleOwner(application))
  );
}

export type VehicleCheckState = { vehicleId: string; state: 'cleared' | 'not_cleared'; check: StoredVehicleCheck };

/** Each vehicle's standing upload-time check; vehicles never checked are left out. */
export async function vehicleChecksAtUpload(
  checks: VehicleCheckRepository | undefined,
  application: Pick<StoredOnboardingApplication, 'id' | 'applicantType' | 'contactFullName' | 'organizationName'>,
  vehicles: readonly StoredOnboardingApplicationVehicle[],
): Promise<VehicleCheckState[]> {
  if (!checks || vehicles.length === 0) return [];
  const latest = await checks.latestPerVehicle(application.id);
  return vehicles.flatMap((vehicle) => {
    const check = latest.get(vehicle.id);
    if (!check) return [];
    return [{ vehicleId: vehicle.id, state: vehicleCleared(check, vehicle, application) ? 'cleared' : 'not_cleared', check }];
  });
}

/** The upload-time vehicle check in the engine's vocabulary, for the reviewer's evidence and the decision. */
export function vehicleResultOf(check: StoredVehicleCheck): KybCheckResult {
  return {
    check: 'vehicle_registration',
    verdict: 'match',
    reference: check.registrationNumber,
    summary: check.verifiedAt
      ? `Verified by ${check.verifiedBy?.email ?? 'an admin'} after the vehicle licence upload check ${check.outcome === 'review' ? 'asked for a manual review' : 'failed'}: ${check.summary}`
      : 'Checked when the vehicle licence was uploaded: the licence, the application and the registry agree.',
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
  latestForVehicle(vehicleId: string): Promise<StoredVehicleCheck | null>;
  /** Keyed by vehicle id. */
  latestPerVehicle(applicationId: string): Promise<Map<string, StoredVehicleCheck>>;
  /** Newest first. */
  attemptsForApplication(applicationId: string): Promise<StoredVehicleCheck[]>;
}

export const VEHICLE_CHECK_REPOSITORY = Symbol('VEHICLE_CHECK_REPOSITORY');

/** The upload refused the vehicle licence; the applicant gets the step verdicts with the message. */
export class VehicleCheckRefusedError extends OnboardingValidationError {
  constructor(
    message: string,
    readonly vehicleCheck: ApplicantVehicleCheck,
    readonly unavailable: boolean,
  ) {
    super('vehicle_license', message);
    this.name = 'VehicleCheckRefusedError';
  }
}
