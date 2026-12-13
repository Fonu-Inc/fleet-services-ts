import { INSTALLER_PORTAL_ROLES } from "@shared/identity";
import type { OnboardingApplicationRepository } from "@auth/onboarding/domain/onboarding-application.repository";
import type { InstallerAccounts } from "../../domain/ports/installer-accounts.port";
import type { StoredInvite } from "../../domain/ports/invite-repository.port";

/**
 * The name the platform already holds for this invitee: the name the inviter gave, the installer record, or
 * the contact on the onboarding application that created the tenant. When one
 * exists the invitee cannot type a different one, so a setup link can't be used
 * to open an account under another person's name.
 */
export async function knownInviteeName(
  invite: Pick<StoredInvite, "role" | "email" | "tenantId" | "fullName">,
  installers?: InstallerAccounts,
  applications?: OnboardingApplicationRepository,
): Promise<string | null> {
  if (invite.fullName?.trim()) return invite.fullName.trim();
  if (INSTALLER_PORTAL_ROLES.includes(invite.role)) return (await installers?.invited(invite.email, invite.role))?.fullName ?? null;
  const application = await applications?.findLatestByTenantId(invite.tenantId);
  if (!application || application.businessEmail.toLowerCase() !== invite.email.toLowerCase()) return null;
  return application.contactFullName.trim() || null;
}

/** The applicant's phone from the onboarding application, so alerts reach them without asking for it again. */
export async function knownInviteePhone(
  invite: Pick<StoredInvite, "role" | "email" | "tenantId">,
  applications?: OnboardingApplicationRepository,
): Promise<string | null> {
  if (INSTALLER_PORTAL_ROLES.includes(invite.role)) return null;
  const application = await applications?.findLatestByTenantId(invite.tenantId);
  if (!application || application.businessEmail.toLowerCase() !== invite.email.toLowerCase()) return null;
  return application.organizationPhone?.trim() || null;
}
