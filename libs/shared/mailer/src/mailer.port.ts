export const MAIL_TRANSPORT = Symbol("MAIL_TRANSPORT");

export type MailAttachment = {
  filename: string;
  contentType: string;
  contentBase64: string;
};

/** The notification service refuses more than this, so a signed event stays under the 1 MB bus limit. */
export const MAX_ATTACHMENT_BYTES = 700 * 1024;

export type MailMessage = {
  to: string;
  subject: string;
  body: string;
  kind?: string;
  attachments?: MailAttachment[];
  dedupeKey?: string;
};

export interface MailTransport {
  send(message: MailMessage): Promise<void>;
}
