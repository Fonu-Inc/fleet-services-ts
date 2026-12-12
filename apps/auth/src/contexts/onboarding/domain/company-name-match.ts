// Mirrored in fleet-web packages/app-core/src/apply/companyName.ts; keep the two in step.
import { personNamesMatch } from '@auth/kyc';
import type { StoredOnboardingApplication } from './onboarding-application.repository';

/** Lowercase, accents and punctuation dropped, single spaces. Word order and every word kept. */
export function normalizeCompanyName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

/** Word for word: only case, accents, punctuation and spacing may differ. */
export function companyNameMatches(typed: string, companyName: string): boolean {
  const a = normalizeCompanyName(typed);
  return a !== '' && a === normalizeCompanyName(companyName);
}

export function indemnityCompanyNameMessage(companyName: string): string {
  return `Company name on the indemnity form must be "${companyName}", exactly as on your application`;
}

export function indemnityFullNameMessage(fullName: string): string {
  return `Full name on the indemnity form must be "${fullName}", exactly as on your application`;
}

/** Who the agreement binds: an owner operator signs as themselves, an enterprise as the company. */
export function indemnityPartyName(
  application: Pick<StoredOnboardingApplication, 'applicantType' | 'organizationName' | 'contactFullName'>,
): string {
  return application.applicantType === 'owner_operator' ? application.contactFullName : application.organizationName;
}

/** Why the typed signer name is refused, or null when it is the right name word for word. */
export function indemnitySignerNameError(
  application: Pick<StoredOnboardingApplication, 'applicantType' | 'organizationName' | 'contactFullName'>,
  signerName: string,
): string | null {
  if (application.applicantType === 'owner_operator') {
    return personNamesMatch(application.contactFullName, signerName)
      ? null
      : indemnityFullNameMessage(application.contactFullName);
  }
  return companyNameMatches(signerName, application.organizationName)
    ? null
    : indemnityCompanyNameMessage(application.organizationName);
}
