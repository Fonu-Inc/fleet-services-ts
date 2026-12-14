export type InviteEmail = {
  email: string;
  role: string;
  inviteToken: string;
};

export type PasswordResetEmail = {
  email: string;
  resetToken: string;
  role?: string;
};

export type VerificationEmail = {
  email: string;
  firstName: string;
  verificationToken: string;
};

export interface AuthNotifier {
  /** Always the tenant app: one method per app, so a use case cannot send a link to the wrong one. */
  sendTenantInviteEmail(input: InviteEmail): Promise<void>;
  /** Invite for a platform administrator. Always resolves to the admin app. */
  sendPlatformInviteEmail(input: InviteEmail): Promise<void>;
  /** Invite for a field installer. Always resolves to the installer app. */
  sendInstallerInviteEmail(input: InviteEmail): Promise<void>;
  sendPasswordResetEmail(input: PasswordResetEmail): Promise<void>;
  sendVerificationEmail(input: VerificationEmail): Promise<void>;
}

export const AUTH_NOTIFIER = Symbol("AUTH_NOTIFIER");
