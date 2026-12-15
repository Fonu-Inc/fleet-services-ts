import type {
  IdentityClaimInput,
  IdentityClaimRepository,
  StoredIdentityClaim,
} from '@auth/onboarding/domain/identity-claim.repository';
import {
  DuplicateIdentityError,
  blocksOtherApplications,
  describeConflict,
  identityClaimsOf,
} from '@auth/onboarding/domain/identity-claims';
import type {
  OnboardingApplicationRepository,
  StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import type { DuplicateChecks } from '../../../../../duplicate-checks';
import {
  applicationNameHolder,
  type OrganizationNameRegistry,
} from '@auth/onboarding/domain/organization-name-registry';

export { DuplicateIdentityError };

/**
 * Refuses an application that reuses another one's CAC certificate, TIN or ID scan, then records what this one claims.
 * Checked on every write, so a conflict is reported on the screen that introduced it.
 */
export async function enforceIdentityClaims(
  identityClaims: IdentityClaimRepository,
  applications: OnboardingApplicationRepository,
  application: StoredOnboardingApplication,
  organizationNames?: OrganizationNameRegistry,
  duplicates?: DuplicateChecks,
): Promise<void> {
  const documents = await applications.findDocumentsByApplicationId(
    application.id,
  );
  const claims = identityClaimsOf(application, documents);
  if (claims.length > 0) {
    const reusedFilesBlock = (await duplicates?.enabled()) ?? true;
    const blocking = (await blockingIdentityConflicts(identityClaims, applications, claims, application.id))
      .filter((claim) => reusedFilesBlock || claim.claimType !== 'document_hash');
    if (blocking.length > 0) {
      throw new DuplicateIdentityError(describeConflict(blocking), [
        ...new Set(blocking.map((claim) => claim.claimType)),
      ]);
    }
  }

  if (organizationNames) {
    const holder = applicationNameHolder(application);
    await organizationNames.claim(holder, application.organizationName);
    if (holder.kind === 'application') await organizationNames.retainOnly(holder, [application.organizationName]);
  }

  await identityClaims.replaceForApplication(application.id, claims);
}

/** Claims another live application already holds. */
export async function blockingIdentityConflicts(
  identityClaims: IdentityClaimRepository,
  applications: OnboardingApplicationRepository,
  claims: IdentityClaimInput[],
  excludingApplicationId: string,
): Promise<StoredIdentityClaim[]> {
  return blockingConflicts(applications, await identityClaims.findConflicts(claims, excludingApplicationId));
}

/** Only live applications hold claims; a rejected one keeps its rows just to explain the decision. */
async function blockingConflicts(
  applications: OnboardingApplicationRepository,
  conflicts: StoredIdentityClaim[],
): Promise<StoredIdentityClaim[]> {
  const blocking: StoredIdentityClaim[] = [];
  const checked = new Map<string, boolean>();

  for (const conflict of conflicts) {
    let blocks = checked.get(conflict.applicationId);
    if (blocks === undefined) {
      const other = await applications.findById(conflict.applicationId);
      blocks = other !== null && blocksOtherApplications(other.status);
      checked.set(conflict.applicationId, blocks);
    }
    if (blocks) blocking.push(conflict);
  }

  return blocking;
}
