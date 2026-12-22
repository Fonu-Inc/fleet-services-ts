import {
  KYC_IDENTIFICATION_TYPES,
  type CacRegistrationQuery,
  type IdentityQuery,
  type KybCheckResult,
  type KybVerification,
  type KybVerificationCheck,
  type TaxIdentificationQuery,
  type VehicleRegistrationQuery,
} from '../domain/kyc';
import type { KycCallContext } from '../domain/kyc-audit';
import {
  auditSubjectOf,
  type KycCheckSupport,
  type KycStoredCheckResult,
  type KycVerification,
} from '../domain/verification';

export type CheckTarget = {
  reference: string;
  run(): Promise<KybCheckResult>;
};

/** One registry call per reference the verification can be asked about for this check. */
export function checkTargetsFor(
  registries: KybVerification,
  verification: KycVerification,
  check: KybVerificationCheck,
): CheckTarget[] {
  const context: KycCallContext = {
    verificationId: verification.id,
    subjectType: auditSubjectOf(verification.subjectType),
    subjectId: verification.subjectId,
  };
  switch (check) {
    case 'cac_registration': {
      const rcNumber = verification.rcNumber;
      const organizationName = verification.organizationName;
      if (!rcNumber || !organizationName) return [];
      const query: CacRegistrationQuery = { rcNumber, organizationName };
      return [
        {
          reference: rcNumber,
          run: () => registries.verifyCacRegistration(query, context),
        },
      ];
    }
    case 'tax_identification': {
      const taxIdentificationNumber = verification.taxIdentificationNumber;
      const organizationName = verification.organizationName;
      if (!taxIdentificationNumber || !organizationName) return [];
      const query: TaxIdentificationQuery = {
        taxIdentificationNumber,
        organizationName,
      };
      return [
        {
          reference: taxIdentificationNumber,
          run: () => registries.verifyTaxIdentification(query, context),
        },
      ];
    }
    case 'identity': {
      const identifier = verification.identificationNumber;
      const identificationType = KYC_IDENTIFICATION_TYPES.find(
        (type) => type === verification.identificationType,
      );
      if (!identifier || !identificationType) return [];
      const query: IdentityQuery = {
        identificationType,
        identificationNumber: identifier.value,
        contactFullName: verification.contactFullName ?? '',
      };
      return [
        {
          reference: identifier.value,
          run: () => registries.verifyIdentity(query, context),
        },
      ];
    }
    case 'vehicle_registration':
      return verification.vehicles.map((vehicle) => {
        const query: VehicleRegistrationQuery = {
          registrationNumber: vehicle.registrationNumber,
          chassisNumber: vehicle.chassisNumber,
          expectedOwnerName: vehicle.expectedOwnerName,
        };
        return {
          reference: vehicle.registrationNumber,
          run: () => registries.verifyVehicleRegistration(query, context),
        };
      });
  }
}

/** What could still be asked, and what already has an answer for every reference. */
export function checkSupport(
  registries: KybVerification,
  verification: KycVerification,
  results: readonly KycStoredCheckResult[],
): KycCheckSupport {
  const referencesFor = (check: KybVerificationCheck) =>
    checkTargetsFor(registries, verification, check).map((target) => target.reference);

  return {
    askable: verification.checks.filter(
      (check) => referencesFor(check).length > 0,
    ),
    complete: verification.checks.filter((check) => {
      const references = referencesFor(check);
      return (
        references.length > 0 &&
        references.every((reference) =>
          results.some(
            (result) =>
              result.check === check &&
              result.reference === reference &&
              result.verdict !== 'unavailable',
          ),
        )
      );
    }),
  };
}
