import type {
  IdentityClaimInput,
  StoredIdentityClaim,
} from './identity-claim.repository';
import type {
  OnboardingApplicationStatus,
  StoredOnboardingApplication,
  StoredOnboardingApplicationDocument,
} from './onboarding-application.repository';

/** Every state except rejected is a live claim on the identity. */
const BLOCKING_STATUSES: readonly OnboardingApplicationStatus[] = [
  'draft',
  'submitted',
  'under_review',
  'changes_requested',
  'approved',
];

export class DuplicateIdentityError extends Error {
  constructor(
    message: string,
    readonly claimTypes: string[],
  ) {
    super(message);
    this.name = 'DuplicateIdentityError';
  }
}

export function blocksOtherApplications(
  status: OnboardingApplicationStatus,
): boolean {
  return BLOCKING_STATUSES.includes(status);
}

/** Everything the application currently claims, recomputed so an edit that drops a value drops the claim; organisation names live in the name registry. */
export function identityClaimsOf(
  application: StoredOnboardingApplication,
  documents: StoredOnboardingApplicationDocument[],
): IdentityClaimInput[] {
  const claims: IdentityClaimInput[] = [];

  if (application.rcNumber) {
    claims.push({ claimType: 'rc_number', claimValue: application.rcNumber });
  }
  if (application.taxIdentificationNumber) {
    claims.push({
      claimType: 'tax_identification_number',
      claimValue: application.taxIdentificationNumber,
    });
  }
  if (application.identificationNumber) {
    claims.push({
      claimType: 'identification_number',
      claimValue: normalizeIdentificationNumber(application.identificationNumber),
    });
  }

  // Owner operators sign in with this number, so two of them can never share it.
  if (application.applicantType === 'owner_operator' && application.organizationPhone) {
    claims.push({ claimType: 'owner_operator_phone', claimValue: application.organizationPhone });
  }

  for (const document of documents) {
    if (!document.fileHash) continue;
    claims.push({ claimType: 'document_hash', claimValue: document.fileHash });
  }

  return dedupe(claims);
}

/** Spacing, dashes and case differ between a typed number and one read off the card. */
export function normalizeIdentificationNumber(value: string): string {
  return value.replace(/[\s\-/]/g, '').toUpperCase();
}

export function describeConflict(conflicts: Array<Pick<StoredIdentityClaim, 'claimType'>>): string {
  const types = [...new Set(conflicts.map((claim) => claim.claimType))];
  return `These details are already on another application: ${types
    .map(claimTypeLabel)
    .join(', ')}.`;
}

function claimTypeLabel(type: StoredIdentityClaim['claimType']): string {
  switch (type) {
    case 'rc_number':
      return 'CAC registration number';
    case 'tax_identification_number':
      return 'tax identification number';
    case 'identification_number':
      return 'identification number';
    case 'document_hash':
      return 'an uploaded document';
    case 'organization_name':
      return 'company name';
    case 'owner_operator_phone':
      return 'phone number';
  }
}

const LEGAL_SUFFIXES = new Set(['ltd', 'limited', 'plc', 'llc', 'inc', 'incorporated']);

/** Case, accents, punctuation, spacing and a trailing Ltd/Limited/PLC don't make a different company. */
export function organizationNameKey(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join(' ');
}

function dedupe(claims: IdentityClaimInput[]): IdentityClaimInput[] {
  const seen = new Set<string>();
  return claims.filter((claim) => {
    const key = `${claim.claimType}:${claim.claimValue}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
