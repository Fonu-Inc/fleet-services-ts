import type { MailMessage } from './mailbox.domain';

/** A message as the mail server holds it, before the platform assigns a thread. */
export type FetchedMessage = Omit<MailMessage, 'id' | 'tenantId' | 'threadId'> & {
  /** The server's sequence marker. Fetching resumes from the highest one seen. */
  uid: number;
};

export type MailboxConnection = {
  host: string;
  port: number;
  username: string;
  password: string;
  secure: boolean;
};

export type FetchRequest = {
  connection: MailboxConnection;
  folder: string;
  /** Fetch strictly after this uid. Zero means the whole folder. */
  sinceUid: number;
  limit: number;
};

/** The folders a mailbox exposes, mapped to the roles the platform cares about. */
export type MailboxFolders = {
  all: string[];
  inbox: string;
  /** Null when the server declares no folder for the role. */
  sent: string | null;
  trash: string | null;
  drafts: string | null;
  junk: string | null;
};

/** Reading a mailbox without naming a protocol, so the adapter can be swapped or moved. */
export interface MailboxReader {
  /** Never assumes folder names: Gmail's sent folder is "[Gmail]/Sent Mail". */
  discoverFolders(connection: MailboxConnection): Promise<MailboxFolders>;
  fetchMessages(request: FetchRequest): Promise<FetchedMessage[]>;
  /** Re-reads the whole message and picks the attachment by position, so a part cannot be mis-addressed. */
  fetchAttachment(request: AttachmentRequest): Promise<AttachmentBytes | null>;
}

export type AttachmentRequest = {
  connection: MailboxConnection;
  folder: string;
  uid: number;
  index: number;
};

export type AttachmentBytes = {
  filename: string;
  contentType: string;
  content: Buffer;
};

export const MAILBOX_READER = Symbol('MAILBOX_READER');
