import type { MailMessage, MailThread } from './mailbox.domain';

export type SyncState = {
  tenantId: string;
  folder: string;
  lastUid: number;
  lastSyncedAt: string | null;
  lastError: string | null;
};

export type ThreadPage = {
  threads: MailThread[];
  total: number;
};

/** Every method is tenant-scoped; there is no cross-tenant read. */
export interface MailboxRepository {
  findThreadIdsByMessageIds(
    tenantId: string,
    messageIds: readonly string[],
  ): Promise<Map<string, string>>;
  saveMessages(messages: readonly MailMessage[]): Promise<void>;
  saveThreads(threads: readonly MailThread[]): Promise<void>;
  listThreads(tenantId: string, limit: number, offset: number): Promise<ThreadPage>;
  /** The push is at-most-once; this is how a reconnecting client recovers what it missed. */
  listThreadsSince(tenantId: string, since: string, limit: number): Promise<ThreadPage>;
  listMessagesInThread(tenantId: string, threadId: string): Promise<MailMessage[]>;
  messagesForThreads(tenantId: string, threadIds: readonly string[]): Promise<MailMessage[]>;
  findByMessageId(tenantId: string, messageId: string): Promise<MailMessage | null>;
  findById(tenantId: string, id: string): Promise<MailMessage | null>;
  /** Updates the local mirror after a flag change has already been written upstream. */
  updateFlags(tenantId: string, id: string, changes: { starred?: boolean; labels?: string[] }): Promise<void>;
  recordDelivery(
    tenantId: string,
    messageId: string,
    status: MailMessage['deliveryStatus'],
    detail: string | null,
  ): Promise<void>;
  getSyncState(tenantId: string, folder: string): Promise<SyncState | null>;
  saveSyncState(state: SyncState): Promise<void>;
}

export const MAILBOX_REPOSITORY = Symbol('MAILBOX_REPOSITORY');
