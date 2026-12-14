import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { SecretCipherService } from '@shared/crypto';
import {
  MAIL_CREDENTIALS_REPOSITORY,
  type MailCredentialsRepository,
} from '../../mail-credentials.repository';
import type { MailAddress } from './mailbox.domain';
import { MAILBOX_READER, type MailboxReader } from './mailbox-reader.port';
import { MAILBOX_SENDER, type MailboxSender, type OutgoingAttachment } from './mailbox-sender.port';
import { MAILBOX_REPOSITORY, type MailboxRepository } from './mailbox.repository';

export class MailboxNotConnectedError extends Error {
  constructor() {
    super('No mailbox is connected for this organisation');
  }
}

export class AttachmentsTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Attachments exceed ${Math.floor(limitBytes / (1024 * 1024))} MB in total`);
  }
}

export class ReplyTargetNotFoundError extends Error {
  constructor(threadId: string) {
    super(`No thread ${threadId} to reply to`);
  }
}

export type SendMailCommand = {
  tenantId: string;
  to: MailAddress[];
  cc?: MailAddress[];
  bcc?: MailAddress[];
  subject: string;
  bodyText?: string | null;
  bodyHtml?: string | null;
  attachments?: OutgoingAttachment[];
  replyToThreadId?: string;
};

// Only when the server declares no sent folder: Gmail's is "[Gmail]/Sent Mail", so it is discovered per mailbox.
const SENT_FOLDER_OF_LAST_RESORT = 'Sent';

// The composed message is held in memory twice (send + Sent copy); most servers refuse above this anyway.
const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024;

@Injectable()
export class SendMailUseCase {
  constructor(
    @Inject(MAIL_CREDENTIALS_REPOSITORY)
    private readonly credentials: MailCredentialsRepository,
    @Inject(MAILBOX_SENDER) private readonly sender: MailboxSender,
    @Inject(MAILBOX_READER) private readonly reader: MailboxReader,
    @Inject(MAILBOX_REPOSITORY) private readonly repository: MailboxRepository,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
  ) {}

  async execute(command: SendMailCommand) {
    const stored = await this.credentials.findByTenant(command.tenantId);
    if (!stored) throw new MailboxNotConnectedError();

    this.assertAttachmentsFit(command.attachments ?? []);

    const thread = await this.resolveReplyHeaders(command);

    const imapConnection = {
      host: stored.imap.host,
      port: stored.imap.port,
      username: stored.imap.username,
      password: this.cipher.decrypt(stored.imap.passwordCiphertext),
      secure: stored.imap.secure,
    };
    const folders = await this.reader.discoverFolders(imapConnection);

    // Generated up front so the delivered message and its Sent copy share one identity.
    const messageId = `<${randomUUID()}@${stored.emailAddress.split('@')[1] ?? 'truckmoov'}>`;

    const outcome = await this.sender.send({
      smtp: {
        host: stored.smtp.host,
        port: stored.smtp.port,
        username: stored.smtp.username,
        password: this.cipher.decrypt(stored.smtp.passwordCiphertext),
        secure: stored.smtp.secure,
      },
      imap: imapConnection,
      sentFolder: folders.sent ?? SENT_FOLDER_OF_LAST_RESORT,
      from: { address: stored.emailAddress, name: stored.displayName },
      to: command.to,
      cc: command.cc ?? [],
      bcc: command.bcc ?? [],
      subject: thread.subject ?? command.subject,
      bodyText: command.bodyText ?? null,
      bodyHtml: command.bodyHtml ?? null,
      attachments: command.attachments ?? [],
      messageId,
      inReplyTo: thread.inReplyTo,
      references: thread.references,
    });

    return {
      messageId: outcome.messageId,
      accepted: outcome.accepted,
      filedToSent: outcome.filedToSent,
      // The message went, but it is missing from Sent until the filing is retried.
      filingError: outcome.filingError,
      threadId: thread.threadId,
    };
  }

  private assertAttachmentsFit(attachments: readonly OutgoingAttachment[]): void {
    const total = attachments.reduce((sum, attachment) => sum + attachment.content.length, 0);
    if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new AttachmentsTooLargeError(MAX_TOTAL_ATTACHMENT_BYTES);
    }
  }

  /** Without References and In-Reply-To the recipient's client shows a reply as a new conversation. */
  private async resolveReplyHeaders(command: SendMailCommand): Promise<{
    threadId: string | null;
    inReplyTo: string | null;
    references: string[];
    subject: string | null;
  }> {
    if (!command.replyToThreadId) {
      return { threadId: null, inReplyTo: null, references: [], subject: null };
    }

    const messages = await this.repository.listMessagesInThread(
      command.tenantId,
      command.replyToThreadId,
    );
    if (messages.length === 0) throw new ReplyTargetNotFoundError(command.replyToThreadId);

    const ordered = [...messages].sort((left, right) => left.sentAt.localeCompare(right.sentAt));
    const parent = ordered[ordered.length - 1];

    return {
      threadId: command.replyToThreadId,
      inReplyTo: parent.messageId,
      references: [...new Set([...parent.references, parent.messageId])],
      subject: parent.subject.toLowerCase().startsWith('re:')
        ? parent.subject
        : `Re: ${parent.subject}`,
    };
  }
}
