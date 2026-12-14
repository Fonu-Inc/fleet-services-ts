/** Policy the session flow honours but does not own; a deployment with no settings row still logs people in. */
export interface SessionPolicyReader {
  /** Idle minutes before a session is refused, or null; with a tenant, the lower of platform and tenant. */
  idleTimeoutMinutes(tenantId?: string): Promise<number | null>;
  /** While true, only platform staff may sign in or renew a session. */
  maintenanceMode(): Promise<boolean>;
  /** False while the tenant's account type (owner operator or enterprise) is switched off. */
  accountTypeOpen?(tenantId: string): Promise<boolean>;
}

export const SESSION_POLICY_READER = Symbol("SESSION_POLICY_READER");
