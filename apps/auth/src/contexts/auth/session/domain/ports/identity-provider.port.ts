import type { AccountScope } from "@shared/access";
import type { AuthUser } from "../entities/auth-user.entity";

export interface IdentityProvider {
  /** Checks the account the email has in this app; its accounts in other apps are not considered. */
  verifyCredentials(email: string, password: string, scope: AccountScope): Promise<AuthUser>;
}

export const IDENTITY_PROVIDER = Symbol("IDENTITY_PROVIDER");
