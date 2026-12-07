import type { Portal } from "@shared/identity";
import type { AuthUser } from "../entities/auth-user.entity";

export interface IdentityProvider {
  /** Checks the account the email has in this app; its accounts in other apps are not considered. */
  verifyCredentials(email: string, password: string, portal: Portal): Promise<AuthUser>;
}

export const IDENTITY_PROVIDER = Symbol("IDENTITY_PROVIDER");
