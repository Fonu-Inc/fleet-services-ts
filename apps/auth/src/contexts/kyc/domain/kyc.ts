import type { KycCallContext } from './kyc-audit';
import type { PersonNameParts } from './person-name';

export const KYB_VERIFICATION_CHECKS = [
  'cac_registration',
  'tax_identification',
  'identity',
  'vehicle_registration',
] as const;
export type KybVerificationCheck = (typeof KYB_VERIFICATION_CHECKS)[number];

export const KYB_VERDICTS = [
  /** The registry confirmed the detail and it matches what was submitted. */
  'match',
  /** The registry answered, and the answer contradicts what was submitted. */
  'mismatch',
  /** The registry has no record of this identifier. */
  'not_found',
  /** No answer: the vendor is down, out of credit, or was never configured. */
  'unavailable',
] as const;
export type KybVerdict = (typeof KYB_VERDICTS)[number];

export type KybCheckResult = {
  check: KybVerificationCheck;
  verdict: KybVerdict;
  /** What the applicant claimed, as sent to the registry. */
  reference: string;
  /** Short reason, shown to a reviewer. Never the raw vendor payload. */
  summary: string;
  /**
   * Fields the registry returned that were compared, and whether each agreed.
   * This is what a reviewer reads when a verdict has to be argued with.
   */
  fields: { name: string; expected: string | null; actual: string | null; matched: boolean }[];
  /** Named so a disputed decision can be traced to who answered it. */
  provider: string;
  checkedAt: Date;
};

export type CacRegistrationQuery = {
  rcNumber: string;
  organizationName: string;
};

export type TaxIdentificationQuery = {
  taxIdentificationNumber: string;
  organizationName: string;
};

export const KYC_IDENTIFICATION_TYPES = ['nin', 'drivers_licence', 'passport'] as const;
export type KycIdentificationType = (typeof KYC_IDENTIFICATION_TYPES)[number];

export type IdentityQuery = {
  identificationType: KycIdentificationType;
  identificationNumber: string;
  contactFullName: string;
  /** When known, the registry's name is compared part by part instead of as one string. */
  contactNameParts?: PersonNameParts;
};

export type VehicleRegistrationQuery = {
  registrationNumber: string;
  chassisNumber: string | null;
  expectedOwnerName: string;
  /** Compared only when the registry returns one. */
  make?: string | null;
};

export type KycCheckQuery =
  | CacRegistrationQuery
  | TaxIdentificationQuery
  | IdentityQuery
  | VehicleRegistrationQuery;

/** A check paired with its own query, so a mismatched pair does not compile. */
export type KycCheckArgs =
  | [check: 'cac_registration', query: CacRegistrationQuery]
  | [check: 'tax_identification', query: TaxIdentificationQuery]
  | [check: 'identity', query: IdentityQuery]
  | [check: 'vehicle_registration', query: VehicleRegistrationQuery];

/**
 * A registry the platform can ask about a business, a person or a vehicle.
 *
 * One port over several vendors on purpose: no single Nigerian provider covers
 * CAC, FIRS and FRSC, so the adapter that answers a given check is a
 * deployment decision rather than something the decision logic should know.
 *
 * An implementation never throws for a failed check. A vendor being down is an
 * `unavailable` verdict, which routes the application to a human, and is not
 * the same thing as a registry saying no.
 */
export interface KybVerification {
  verifyCacRegistration(
    query: CacRegistrationQuery,
    context?: KycCallContext,
  ): Promise<KybCheckResult>;
  verifyTaxIdentification(
    query: TaxIdentificationQuery,
    context?: KycCallContext,
  ): Promise<KybCheckResult>;
  verifyIdentity(
    query: IdentityQuery,
    context?: KycCallContext,
  ): Promise<KybCheckResult>;
  verifyVehicleRegistration(
    query: VehicleRegistrationQuery,
    context?: KycCallContext,
  ): Promise<KybCheckResult>;
}

export const KYB_VERIFICATION = Symbol('KYB_VERIFICATION');

export const NO_REGISTRY_FOR_CHECK = 'No registry is configured for this check.';

/** Silence is never consent: anything unanswered routes to a person. */
export function unavailable(
  check: KybVerificationCheck,
  reference: string,
  provider: string,
  summary: string,
): KybCheckResult {
  return {
    check,
    verdict: 'unavailable',
    reference,
    summary,
    fields: [],
    provider,
    checkedAt: new Date(),
  };
}

/** The identifier sent to the registry for this check. */
export function referenceOf(...[check, query]: KycCheckArgs): string {
  switch (check) {
    case 'cac_registration':
      return query.rcNumber;
    case 'tax_identification':
      return query.taxIdentificationNumber;
    case 'identity':
      return query.identificationNumber;
    case 'vehicle_registration':
      return query.registrationNumber;
  }
}
