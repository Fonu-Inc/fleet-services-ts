export type AlertInboxState = { alertId: string; readAt: Date; clearedAt: Date | null };

/** One person's read and cleared marks on alerts; a colleague's bell is never touched. */
export interface AlertInboxRepository {
  findStates(tenantId: string, userId: string, alertIds: readonly string[]): Promise<Map<string, AlertInboxState>>;
  markRead(tenantId: string, userId: string, alertIds: readonly string[], at: Date): Promise<void>;
  /** Clearing also marks read. */
  markCleared(tenantId: string, userId: string, alertIds: readonly string[], at: Date): Promise<void>;
}

export const ALERT_INBOX_REPOSITORY = Symbol("ALERT_INBOX_REPOSITORY");
