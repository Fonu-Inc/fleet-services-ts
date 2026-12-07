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

export type IdentityQuery = {
  identificationType: string;
  identificationNumber: string;
  contactFullName: string;
};

export type VehicleRegistrationQuery = {
  registrationNumber: string;
  chassisNumber: string | null;
  expectedOwnerName: string;
};

/** The input of one check, before it is narrowed to a provider's own shape. */
export type KycCheckQuery =
  | CacRegistrationQuery
  | TaxIdentificationQuery
  | IdentityQuery
  | VehicleRegistrationQuery;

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
  verifyCacRegistration(query: CacRegistrationQuery): Promise<KybCheckResult>;
  verifyTaxIdentification(
    query: TaxIdentificationQuery,
  ): Promise<KybCheckResult>;
  verifyIdentity(query: IdentityQuery): Promise<KybCheckResult>;
  verifyVehicleRegistration(
    query: VehicleRegistrationQuery,
  ): Promise<KybCheckResult>;
}

export const KYB_VERIFICATION = Symbol('KYB_VERIFICATION');

/**
 * A check nothing could answer.
 *
 * Silence is never consent: every path that cannot produce an answer produces
 * this verdict, which routes the application to a person.
 */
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

/**
 * What was asked, as a masked reference a log line or an audit row may carry.
 *
 * The number itself is the applicant's identifier and never leaves the result
 * object; the registry uses this only where a row has to say which submission
 * an answer was about.
 */
export function referenceOf(
  check: KybVerificationCheck,
  query: KycCheckQuery,
): string {
  switch (check) {
    case 'cac_registration':
      return (query as CacRegistrationQuery).rcNumber;
    case 'tax_identification':
      return (query as TaxIdentificationQuery).taxIdentificationNumber;
    case 'identity':
      return (query as IdentityQuery).identificationNumber;
    case 'vehicle_registration':
      return (query as VehicleRegistrationQuery).registrationNumber;
  }
}
