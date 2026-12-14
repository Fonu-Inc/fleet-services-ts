import type { MailboxConnection } from './mailbox-reader.port';

export type FlagChanges = {
  starred?: boolean;
  addLabels?: string[];
  removeLabels?: string[];
};

/** Writes a single-message change back upstream so the tenant's mail client and this platform never diverge. */
export interface MailboxFlagsWriter {
  setFlags(connection: MailboxConnection, folder: string, uid: number, changes: FlagChanges): Promise<void>;
}

export const MAILBOX_FLAGS_WRITER = Symbol('MAILBOX_FLAGS_WRITER');
