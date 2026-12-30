export const IDENTITY_CLAIM_TYPES = [
  'rc_number',
  'tax_identification_number',
  'identification_number',
  'document_hash',
  'organization_name',
  'owner_operator_phone',
] as const;
export type IdentityClaimType = (typeof IDENTITY_CLAIM_TYPES)[number];

/** Something an application says identifies it, so a CAC certificate or file reused under a second email is caught. */
export type StoredIdentityClaim = {
  id: string;
  applicationId: string;
  claimType: IdentityClaimType;
  claimValue: string;
  createdAt: Date;
};

export type IdentityClaimInput = {
  claimType: IdentityClaimType;
  claimValue: string;
};

export interface IdentityClaimRepository {
  /** Replaces the application's claims with `claims`, so a corrected value stops blocking its real owner. */
  replaceForApplication(
    applicationId: string,
    claims: IdentityClaimInput[],
  ): Promise<void>;
  findConflicts(
    claims: IdentityClaimInput[],
    excludingApplicationId: string,
  ): Promise<StoredIdentityClaim[]>;
  deleteForApplication(applicationId: string): Promise<void>;
}

export const IDENTITY_CLAIM_REPOSITORY = Symbol('IDENTITY_CLAIM_REPOSITORY');
