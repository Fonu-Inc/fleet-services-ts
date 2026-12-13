import type {
  KybVerificationCheck,
  KycIdentificationType,
  KycStoredCheckResult,
  KycVerification,
  KycVerificationRequest,
} from '@auth/kyc';
import type { KycCheck, KycVerdict, StoredKyc } from '../domain/kyc';

const CHECK_LABELS: Record<KybVerificationCheck, string> = {
  cac_registration: 'CAC registration',
  tax_identification: 'TIN',
  identity: 'ID',
  vehicle_registration: 'vehicle registration',
};

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function identificationTypeOf(idType: unknown): KycIdentificationType | null {
  switch (idType) {
    case 'nin':
    case 'drivers_licence':
      return idType;
    case 'international_passport':
      return 'passport';
    default:
      return null;
  }
}

/**
 * What the engine is asked for a partner or an installer.
 *
 * A partner is checked on its company (CAC, and TIN when one was given) and on
 * its contact person's ID; an installer on their ID. A type no registry checks
 * is a person's call: for an installer it never becomes a request, for a
 * partner the company is still checked and the documents check sends it to a
 * person. The documents are read and compared by KycDocumentChecks, not here.
 */
export function kycVerificationRequestOf(
  record: StoredKyc,
): { request: KycVerificationRequest } | { review: KycVerdict } {
  const f = record.fields;

  if (record.subjectType === 'partner') {
    const tin = textOf(f.tin);
    const contactIdType = identificationTypeOf(f.contactIdType);
    return {
      request: {
        subjectType: 'partner',
        subjectId: record.subjectId,
        checks: [
          'cac_registration',
          ...(tin ? ['tax_identification' as const] : []),
          ...(contactIdType ? ['identity' as const] : []),
        ],
        organizationName: textOf(f.companyName),
        rcNumber: textOf(f.cacNumber),
        taxIdentificationNumber: tin || null,
        ...(contactIdType
          ? {
              contactFullName: [f.contactFirstName, f.contactMiddleName, f.contactLastName].map(textOf).filter(Boolean).join(' '),
              identificationType: contactIdType,
              identificationNumber: textOf(f.contactIdNumber),
            }
          : {}),
      },
    };
  }

  const identificationType = identificationTypeOf(f.idType);
  if (!identificationType) {
    return { review: { status: 'manual_review', reason: 'This ID type cannot be checked automatically.' } };
  }
  return {
    request: {
      subjectType: 'installer',
      subjectId: record.subjectId,
      checks: ['identity'],
      contactFullName: [f.firstName, f.middleName, f.lastName].map(textOf).filter(Boolean).join(' '),
      identificationType,
      identificationNumber: textOf(f.idNumber),
    },
  };
}

/** False when the record changed after this verification was asked: its answer is about old details. */
export function askedFor(request: KycVerificationRequest, verification: KycVerification): boolean {
  const formNumber =
    verification.identificationNumber?.source === 'form' ? verification.identificationNumber.value : null;
  const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
  return (
    [...request.checks].sort().join(',') === [...verification.checks].sort().join(',') &&
    same(request.organizationName, verification.organizationName) &&
    same(request.rcNumber, verification.rcNumber) &&
    same(request.taxIdentificationNumber, verification.taxIdentificationNumber) &&
    same(request.identificationType, verification.identificationType) &&
    same(request.identificationNumber, formNumber) &&
    same(request.contactFullName, verification.contactFullName)
  );
}

/**
 * The verdict and each check's outcome, in the shape the admin screens read.
 * Reasons and checks name the check only: summaries quote registry values the applicant must not see.
 */
export function kycVerdictOf(
  verification: KycVerification,
  results: readonly KycStoredCheckResult[],
): KycVerdict {
  const checks: KycCheck[] = results.map((r) => ({ check: r.check, label: CHECK_LABELS[r.check], verdict: r.verdict }));
  const labels = (verdicts: string[]) => [
    ...new Set(results.filter((r) => verdicts.includes(r.verdict)).map((r) => CHECK_LABELS[r.check])),
  ];

  if (verification.state === 'passed') return { status: 'verified', reason: null, checks };
  if (verification.state === 'failed') {
    const failed = labels(['mismatch', 'not_found']);
    return {
      status: 'rejected',
      reason: failed.length
        ? `The ${failed.join(' and ')} details do not match the registry.`
        : 'The details do not match the registry.',
      checks,
    };
  }
  const unchecked = labels(['unavailable']);
  return {
    status: 'manual_review',
    reason: unchecked.length
      ? `The ${unchecked.join(' and ')} could not be checked automatically.`
      : 'A person needs to confirm these details.',
    checks,
  };
}
