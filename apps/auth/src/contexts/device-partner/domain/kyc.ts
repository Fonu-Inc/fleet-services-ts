import { OnboardingValidationError, validateBusinessEmail, validateNigerianPhone } from '@auth/onboarding/domain/onboarding-application.validation';
import { canonicalLga, requireAddressLine, requireCity, requireState } from '@shared/nigeria';
import { isInstallerCapability, type InstallerCapability } from '@auth/installation/domain/installer';

export const KYC_SUBJECTS = ['partner', 'installer'] as const;
export type KycSubject = (typeof KYC_SUBJECTS)[number];

export const KYC_STATUSES = ['not_started', 'in_progress', 'verifying', 'verified', 'rejected', 'manual_review'] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];

/** One registry check's outcome. No registry values: those stay in the provider audit. */
export type KycCheck = { check: string; label: string; verdict: string };

/** Who settled the KYC: the automated registry checks, or an admin. */
export type KycDecider = { kind: 'system' } | { kind: 'admin'; id: string; email: string };

export type KycDocument = { key: string; fileName: string; mimeType: string; size: number; uploadedAt: string };

export type StoredKyc = {
  subjectType: KycSubject;
  subjectId: string;
  status: KycStatus;
  fields: Record<string, unknown>;
  documents: Record<string, KycDocument>;
  submittedAt: Date | null;
  verifiedAt: Date | null;
  decisionReason: string | null;
  checks: KycCheck[];
  decidedBy: KycDecider | null;
  decidedAt: Date | null;
  updatedAt: Date;
};

export const WORKING_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const TIME_SLOTS = ['08:00-10:00', '10:00-12:00', '12:00-14:00', '14:00-16:00', '16:00-18:00'] as const;
export const ID_TYPES = ['nin', 'drivers_licence', 'voters_card', 'international_passport'] as const;

export const PARTNER_DOCUMENTS = {
  certificate_of_incorporation: true,
  proof_of_address: true,
  contact_id: true,
  tin_certificate: false,
} as const;
export const INSTALLER_DOCUMENTS = { id_copy: true } as const;

export const PARTNER_REQUIRED_FIELDS = [
  'companyName', 'contactFirstName', 'contactLastName', 'companyEmail', 'companyPhone', 'address', 'state', 'city', 'cacNumber',
  'contactIdType', 'contactIdNumber',
] as const;
export const INSTALLER_REQUIRED_FIELDS = [
  'firstName', 'lastName', 'email', 'phoneNumber', 'state', 'city', 'lga', 'serviceAreas',
  'capabilities', 'workingDays', 'timeSlots', 'idType', 'idNumber',
] as const;

/** The ID whose registry photo the liveness check matches the face against. */
export const LIVENESS_ID_FIELDS = {
  partner: { type: 'contactIdType', number: 'contactIdNumber' },
  installer: { type: 'idType', number: 'idNumber' },
} as const satisfies Record<KycSubject, { type: string; number: string }>;

export const KYC_LIVENESS_MESSAGES = {
  id_first: 'Add your ID type and ID number before the liveness check.',
  id_changed: 'Your ID details changed. Start the liveness check again.',
  not_passed: 'Complete the liveness check before you submit.',
} as const;

export function documentTypesOf(subject: KycSubject): Record<string, boolean> {
  return subject === 'partner' ? PARTNER_DOCUMENTS : INSTALLER_DOCUMENTS;
}

const fail = (field: string, message: string): never => {
  throw new OnboardingValidationError(field, message);
};

const text = (field: string, value: unknown, max: number): string => {
  const v = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (v.length < 1 || v.length > max) fail(field, `${field} must be between 1 and ${max} characters`);
  return v;
};

const middleName = (field: string, value: unknown): string | null => {
  const middle = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (middle.length > 60) fail(field, `${field} must be at most 60 characters`);
  if (/\d/.test(middle)) fail(field, `${field} must not contain digits`);
  return middle || null;
};

const idNumber = (field: string, value: unknown): string => {
  const id = String(value ?? '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{6,20}$/.test(id)) fail(field, 'ID number must be 6 to 20 letters or digits');
  return id;
};

const pickList = <T extends string>(field: string, value: unknown, allowed: readonly T[]): T[] => {
  if (!Array.isArray(value) || value.length === 0) fail(field, `${field} must be a non-empty list`);
  const items = [...new Set((value as unknown[]).map((v) => String(v ?? '').trim()))];
  const unknown = items.filter((v) => !(allowed as readonly string[]).includes(v));
  if (unknown.length) fail(field, `Unknown ${field}: ${unknown.join(', ')}`);
  return items as T[];
};

/** Checks each sent field's format and returns the fields to store. City needs the state it belongs to. */
export function validateKycFields(subject: KycSubject, input: Record<string, unknown>, stored: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  const has = (k: string) => input[k] !== undefined;
  const state = has('state') ? requireState(input.state) : (stored.state as string | undefined);
  if (has('state')) out.state = state;
  if (has('city')) out.city = requireCity(input.city, state ?? null, false);

  if (subject === 'partner') {
    if (has('companyName')) out.companyName = text('companyName', input.companyName, 160);
    if (has('contactFirstName')) out.contactFirstName = text('contactFirstName', input.contactFirstName, 60);
    if (has('contactMiddleName')) out.contactMiddleName = middleName('contactMiddleName', input.contactMiddleName);
    if (has('contactLastName')) out.contactLastName = text('contactLastName', input.contactLastName, 60);
    if (has('contactIdType')) out.contactIdType = pickList('contactIdType', [input.contactIdType], ID_TYPES)[0];
    if (has('contactIdNumber')) out.contactIdNumber = idNumber('contactIdNumber', input.contactIdNumber);
    if (['contactFirstName', 'contactMiddleName', 'contactLastName'].some(has)) {
      // Kept whole for the screens that show one name; the parts are what is checked.
      const part = (k: string) => (k in out ? out[k] : stored[k]);
      out.contactName = [part('contactFirstName'), part('contactMiddleName'), part('contactLastName')]
        .filter((v) => typeof v === 'string' && v).join(' ');
    }
    if (has('companyEmail')) out.companyEmail = validateBusinessEmail(input.companyEmail);
    if (has('companyPhone')) out.companyPhone = validateNigerianPhone(input.companyPhone, 'companyPhone');
    if (has('address')) out.address = requireAddressLine(input.address, 'address');
    if (has('cacNumber')) {
      const cac = String(input.cacNumber ?? '').replace(/\s+/g, '').toUpperCase();
      if (!/^(RC|BN|IT|LP|LLP)?\d{4,8}$/.test(cac)) fail('cacNumber', 'CAC number must be RC, BN, IT, LP or LLP followed by digits');
      out.cacNumber = cac;
    }
    if (has('tin')) {
      const tin = String(input.tin ?? '').replace(/[\s-]/g, '');
      if (tin && !/^\d{8,14}$/.test(tin)) fail('tin', 'TIN must be 8 to 14 digits');
      out.tin = tin || null;
    }
    return out;
  }

  if (has('firstName')) out.firstName = text('firstName', input.firstName, 60);
  if (has('middleName')) out.middleName = middleName('middleName', input.middleName);
  if (has('lastName')) out.lastName = text('lastName', input.lastName, 60);
  if (has('phoneNumber')) out.phoneNumber = validateNigerianPhone(input.phoneNumber, 'phoneNumber');
  if (has('lga')) {
    if (!state) fail('lga', 'Choose a state first');
    out.lga = canonicalLga(state!, input.lga) ?? fail('lga', 'Local government area must belong to the selected state');
  }
  if (has('serviceAreas')) {
    if (!state) fail('serviceAreas', 'Choose a state first');
    if (!Array.isArray(input.serviceAreas) || input.serviceAreas.length === 0) fail('serviceAreas', 'Choose at least one service area');
    out.serviceAreas = [...new Set((input.serviceAreas as unknown[]).map((area) =>
      canonicalLga(state!, area) ?? fail('serviceAreas', `${String(area)} is not a local government area of ${state}`)))];
  }
  if (has('capabilities')) {
    if (!Array.isArray(input.capabilities) || input.capabilities.length === 0) fail('capabilities', 'Choose at least one capability');
    const items = [...new Set((input.capabilities as unknown[]).map((c) => String(c ?? '').trim()))];
    const unknown = items.filter((c) => !isInstallerCapability(c));
    if (unknown.length) fail('capabilities', `Unknown capabilities: ${unknown.join(', ')}`);
    out.capabilities = items;
  }
  if (has('workingDays')) out.workingDays = pickList('workingDays', input.workingDays, WORKING_DAYS);
  if (has('timeSlots')) out.timeSlots = pickList('timeSlots', input.timeSlots, TIME_SLOTS);
  if (has('idType')) out.idType = pickList('idType', [input.idType], ID_TYPES)[0];
  if (has('idNumber')) out.idNumber = idNumber('idNumber', input.idNumber);
  return out;
}

/**
 * What a partner sets when adding an installer: capabilities, working days and hours (all required) and an
 * optional middle name, checked against the installer KYC lists and stored as KYC fields.
 */
export function partnerInstallerFields(input: Record<string, unknown>) {
  const fields = validateKycFields('installer', {
    capabilities: input.capabilities ?? null,
    workingDays: input.workingDays ?? null,
    timeSlots: input.timeSlots ?? null,
    ...(input.middleName !== undefined ? { middleName: input.middleName } : {}),
  }, {});
  return fields as { capabilities: InstallerCapability[]; workingDays: string[]; timeSlots: string[]; middleName?: string | null };
}

/** A partner's change to an installer's working days or hours. */
export function installerScheduleChange({ workingDays, timeSlots }: { workingDays?: unknown; timeSlots?: unknown }) {
  const schedule = validateKycFields('installer', { workingDays, timeSlots }, {});
  if (!Object.keys(schedule).length) fail('body', 'Nothing to change');
  return schedule as { workingDays?: string[]; timeSlots?: string[] };
}

/** The required items still missing; fields may be overlaid with values held elsewhere (e.g. the installer's name). */
export function missingKycItems(subject: KycSubject, fields: Record<string, unknown>, documents: Record<string, KycDocument>): string[] {
  const required = subject === 'partner' ? PARTNER_REQUIRED_FIELDS : INSTALLER_REQUIRED_FIELDS;
  const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
  const docs = Object.entries(documentTypesOf(subject)).filter(([, req]) => req).map(([type]) => type);
  // A TIN certificate is checked against the TIN, so uploading one makes the TIN required.
  const tin = subject === 'partner' && documents.tin_certificate && empty(fields.tin) ? ['tin'] : [];
  return [...required.filter((f) => empty(fields[f])), ...tin, ...docs.filter((d) => !documents[d])];
}

export function requiredKycCount(subject: KycSubject): number {
  const docs = Object.values(documentTypesOf(subject)).filter(Boolean).length;
  return (subject === 'partner' ? PARTNER_REQUIRED_FIELDS.length : INSTALLER_REQUIRED_FIELDS.length) + docs;
}

/** Statuses that keep the portal open. */
export const isKycCleared = (status: KycStatus | undefined) => status === 'verified';

export type KycVerdict = {
  status: 'verified' | 'rejected' | 'manual_review' | 'verifying';
  reason: string | null;
  checks?: KycCheck[];
};

/** Rejected by the registry checks, not by an admin. */
export const isKycFailed = (k: Pick<StoredKyc, 'status' | 'decidedBy'>) => k.status === 'rejected' && k.decidedBy?.kind === 'system';

/** Checks submitted KYC details against the identity registries. */
export interface KycVerifier {
  verify(record: StoredKyc): Promise<KycVerdict>;
}

export const KYC_VERIFIER = Symbol('KYC_VERIFIER');

/** KYC failures log the error class only: a message can quote the request or a file key. */
export function errorClass(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}
