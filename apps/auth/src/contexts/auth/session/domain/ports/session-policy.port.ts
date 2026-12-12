/**
 * Policy the session flow has to honour but does not own.
 *
 * Read through a port rather than by reaching for platform settings directly:
 * the session context should not know that an administrator screen exists, and
 * a deployment with no settings row still has to log people in.
 */
export interface SessionPolicyReader {
  /**
   * Idle minutes before a session is refused, or null for no timeout. With a
   * tenant, the lower of the platform's and the tenant's own timeout.
   */
  idleTimeoutMinutes(tenantId?: string): Promise<number | null>;
  /** While true, only platform staff may sign in or renew a session. */
  maintenanceMode(): Promise<boolean>;
  /** False while the tenant's account type (owner operator or enterprise) is switched off. */
  accountTypeOpen?(tenantId: string): Promise<boolean>;
}

export const SESSION_POLICY_READER = Symbol("SESSION_POLICY_READER");
