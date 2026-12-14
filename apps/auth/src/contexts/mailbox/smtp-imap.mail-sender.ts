import { Injectable, Logger } from '@nestjs/common';
import { ImapFlow } from 'imapflow';
import * as nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer';
import { isPubliclyRoutableHost } from '@shared/http';
import type { MailAddress } from './mailbox.domain';
import { UnsafeMailboxHostError } from './imap-mailbox.reader';
import type { MailboxSender, SendOutcome, SendRequest } from './mailbox-sender.port';

@Injectable()
export class SmtpImapMailSender implements MailboxSender {
  private readonly logger = new Logger(SmtpImapMailSender.name);

  async send(request: SendRequest): Promise<SendOutcome> {
    // Re-checked at connect time: DNS can be repointed at a private address after the credential was saved.
    for (const host of [request.smtp.host, request.imap.host]) {
      if (!isPubliclyRoutableHost(host)) throw new UnsafeMailboxHostError(host);
    }

    // Composed once so the filed copy is byte-identical to what was delivered (and matches its bounce).
    const raw = await this.compose(request);

    await this.transmit(request, raw);

    // The relay has accepted: a filing failure must be retried alone, never the send.
    try {
      await this.fileToSent(request, raw);
      return { messageId: request.messageId, accepted: true, filedToSent: true, filingError: null };
    } catch (error) {
      const filingError = error instanceof Error ? error.message : 'append to sent failed';
      this.logger.error(`mail_append_failed:${request.messageId}:${filingError}`);
      return { messageId: request.messageId, accepted: true, filedToSent: false, filingError };
    }
  }

  private async compose(request: SendRequest): Promise<Buffer> {
    return new MailComposer({
      from: toNodemailerAddress(request.from),
      to: request.to.map(toNodemailerAddress),
      cc: request.cc.map(toNodemailerAddress),
      bcc: request.bcc.map(toNodemailerAddress),
      subject: request.subject,
      text: request.bodyText ?? undefined,
      html: request.bodyHtml ?? undefined,
      attachments: request.attachments.map((attachment) => ({
        filename: attachment.filename,
        contentType: attachment.contentType,
        content: attachment.content,
      })),
      messageId: request.messageId,
      inReplyTo: request.inReplyTo ?? undefined,
      // Without these the recipient's client shows a reply as a new conversation.
      references: request.references.length > 0 ? request.references : undefined,
    })
      .compile()
      .build();
  }

  private async transmit(request: SendRequest, raw: Buffer): Promise<void> {
    const transporter = nodemailer.createTransport({
      host: request.smtp.host,
      port: request.smtp.port,
      secure: request.smtp.secure,
      auth: { user: request.smtp.username, pass: request.smtp.password },
    });

    try {
      // An explicit envelope addresses bcc recipients without a Bcc header in the delivered bytes.
      await transporter.sendMail({
        envelope: {
          from: request.from.address,
          to: [...request.to, ...request.cc, ...request.bcc].map((address) => address.address),
        },
        raw,
      });
    } finally {
      transporter.close();
    }
  }

  private async fileToSent(request: SendRequest, raw: Buffer): Promise<void> {
    const client = new ImapFlow({
      host: request.imap.host,
      port: request.imap.port,
      secure: request.imap.secure,
      auth: { user: request.imap.username, pass: request.imap.password },
      logger: false,
    });

    await client.connect();
    try {
      await client.append(request.sentFolder, raw, ['\\Seen']);
    } finally {
      // Already filed; a failed logout must not report the filing as failed.
      await client.logout().catch(() => {});
    }
  }
}

function toNodemailerAddress(address: MailAddress) {
  return address.name ? { name: address.name, address: address.address } : address.address;
}
