import type { MailAddress } from './mailbox.domain';
import type { MailboxConnection } from './mailbox-reader.port';

export type OutgoingAttachment = {
  filename: string;
  contentType: string;
  content: Buffer;
};

export type SendRequest = {
  smtp: MailboxConnection;
  imap: MailboxConnection;
  /** Where the composed copy is filed. Discovered per mailbox, not assumed. */
  sentFolder: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: OutgoingAttachment[];
  /** Ours, generated before sending so both copies carry the same one. */
  messageId: string;
  /** Set when replying, so the recipient's client threads it correctly. */
  inReplyTo: string | null;
  references: string[];
};

export type SendOutcome = {
  messageId: string;
  /** The relay accepted it. Not a delivery receipt: SMTP does not give one. */
  accepted: boolean;
  filedToSent: boolean;
  /** Present when the send succeeded but filing did not. */
  filingError: string | null;
};

/** Sends and files to Sent as one operation: SMTP alone never puts anything in Sent. */
export interface MailboxSender {
  send(request: SendRequest): Promise<SendOutcome>;
}

export const MAILBOX_SENDER = Symbol('MAILBOX_SENDER');
