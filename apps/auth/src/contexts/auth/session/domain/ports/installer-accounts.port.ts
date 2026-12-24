/** partnerName: the company the installer works for; null for a partner's own invite or an installer without one. */
export type InvitedInstaller = { fullName: string; partnerName: string | null };

/**
 * The installer record behind an installer invite. Accepting the invite
 * creates the sign-in, and the record is what links to it.
 */
export interface InstallerAccounts {
  /** The installer waiting on an invite to this address, or null. */
  /** `role` says which identity: one email can be both an installer and a device partner. */
  invited(email: string, role: string): Promise<InvitedInstaller | null>;
  /** Links the new sign-in and makes the installer active. */
  activate(email: string, userId: string, role: string): Promise<void>;
}

export const INSTALLER_ACCOUNTS = Symbol('INSTALLER_ACCOUNTS');
