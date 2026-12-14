import { Injectable, Logger } from '@nestjs/common';
import { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import { orFallback } from '@shared/errors';
import { isPubliclyRoutableHost } from '@shared/http';
import type { MailAddress, MailAttachment } from './mailbox.domain';
import type {
  AttachmentBytes,
  AttachmentRequest,
  FetchRequest,
  FetchedMessage,
  MailboxConnection,
  MailboxFolders,
  MailboxReader,
} from './mailbox-reader.port';
import type { FlagChanges, MailboxFlagsWriter } from './mailbox-flags-writer.port';

export class UnsafeMailboxHostError extends Error {
  constructor(host: string) {
    super(`${host} is not a reachable public mail host`);
  }
}

// Any other flag is a keyword the user or their mail client added, which this platform treats as a label.
const SYSTEM_IMAP_FLAGS = new Set(['\\Seen', '\\Flagged', '\\Answered', '\\Deleted', '\\Draft', '\\Recent']);

@Injectable()
export class ImapMailboxReader implements MailboxReader, MailboxFlagsWriter {
  private readonly logger = new Logger(ImapMailboxReader.name);

  async discoverFolders(connection: MailboxConnection): Promise<MailboxFolders> {
    return this.withClient(connection, async (client) => {
      const listed = await client.list();
      const byRole = (role: string) =>
        listed.find((folder) => folder.specialUse === role)?.path ?? null;

      return {
        all: listed.map((folder) => folder.path),
        // INBOX is the one name IMAP does fix, so it needs no discovery.
        inbox: listed.find((folder) => folder.path.toUpperCase() === 'INBOX')?.path ?? 'INBOX',
        sent: byRole('\\Sent') ?? fallbackByName(listed, ['sent']),
        trash: byRole('\\Trash') ?? fallbackByName(listed, ['trash', 'deleted']),
        drafts: byRole('\\Drafts') ?? fallbackByName(listed, ['draft']),
        junk: byRole('\\Junk') ?? fallbackByName(listed, ['junk', 'spam']),
      };
    });
  }

  async fetchMessages(request: FetchRequest): Promise<FetchedMessage[]> {
    return this.withFolder(request.connection, request.folder, (client) => this.readFolder(client, request));
  }

  async fetchAttachment(request: AttachmentRequest): Promise<AttachmentBytes | null> {
    return this.withFolder(request.connection, request.folder, async (client) => {
      const message = await client.fetchOne(String(request.uid), { source: true }, { uid: true });
      if (!message || !message.source) return null;

      const parsed = await simpleParser(message.source);
      const attachment = parsed.attachments?.[request.index];
      if (!attachment) return null;

      return {
        filename: attachment.filename ?? `attachment-${request.index + 1}`,
        contentType: attachment.contentType ?? 'application/octet-stream',
        content: attachment.content as Buffer,
      };
    });
  }

  /** Writes to the real mailbox first; the caller updates the local mirror only once this succeeds. */
  async setFlags(
    connection: MailboxConnection,
    folder: string,
    uid: number,
    changes: FlagChanges,
  ): Promise<void> {
    await this.withFolder(connection, folder, async (client) => {
      const add: string[] = [...(changes.addLabels ?? [])];
      const remove: string[] = [...(changes.removeLabels ?? [])];
      if (changes.starred === true) add.push('\\Flagged');
      if (changes.starred === false) remove.push('\\Flagged');

      if (add.length > 0) {
        await client.messageFlagsAdd(String(uid), add, { uid: true });
      }
      if (remove.length > 0) {
        await client.messageFlagsRemove(String(uid), remove, { uid: true });
      }
    });
  }

  private async withFolder<T>(
    connection: MailboxConnection,
    folder: string,
    work: (client: ImapFlow) => Promise<T>,
  ): Promise<T> {
    return this.withClient(connection, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        return await work(client);
      } finally {
        lock.release();
      }
    });
  }

  private async withClient<T>(connection: MailboxConnection, work: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = await this.connect(connection);
    try {
      return await work(client);
    } finally {
      // The work already succeeded or failed on its own; a failed logout must not change that.
      await client.logout().catch(() => {});
    }
  }

  private async connect(connection: MailboxConnection): Promise<ImapFlow> {
    // Re-checked at connect time: DNS can be repointed at a private address after the credential was saved.
    if (!isPubliclyRoutableHost(connection.host)) {
      throw new UnsafeMailboxHostError(connection.host);
    }

    const client = new ImapFlow({
      host: connection.host,
      port: connection.port,
      secure: connection.secure,
      auth: { user: connection.username, pass: connection.password },
      logger: false,
    });
    await client.connect();
    return client;
  }

  private async readFolder(client: ImapFlow, request: FetchRequest): Promise<FetchedMessage[]> {
    const messages: FetchedMessage[] = [];
    const range = `${request.sinceUid + 1}:*`;

    for await (const item of client.fetch(range, { uid: true, source: true, flags: true }, { uid: true })) {
      if (messages.length >= request.limit) break;
      if (!item.source) continue;

      const source = item.source;
      // One malformed mail must not block the mailbox from ever advancing past it.
      const message = await orFallback(
        async () => toFetchedMessage(await simpleParser(source), item.uid, request.folder, item.flags),
        null,
        (error) =>
          this.logger.warn(`mail_parse_failed:uid=${item.uid}:${error instanceof Error ? error.message : 'unknown'}`),
      );
      if (message) messages.push(message);
    }

    return messages;
  }
}

function toFetchedMessage(
  parsed: ParsedMail,
  uid: number,
  folder: string,
  flags: Set<string> | undefined,
): FetchedMessage {
  const sentAt = parsed.date?.toISOString() ?? new Date().toISOString();

  return {
    // A message with no Message-ID still needs a stable identity within this mailbox.
    messageId: parsed.messageId ?? `uid-${uid}@local`,
    inReplyTo: parsed.inReplyTo ?? null,
    references: normaliseReferences(parsed.references),
    folder,
    subject: parsed.subject ?? '(no subject)',
    from: toAddresses(parsed.from)[0] ?? { address: 'unknown', name: null },
    to: toAddresses(parsed.to),
    cc: toAddresses(parsed.cc),
    bcc: toAddresses(parsed.bcc),
    bodyText: parsed.text ?? null,
    bodyHtml: typeof parsed.html === 'string' ? parsed.html : null,
    attachments: toAttachments(parsed),
    sentAt,
    receivedAt: new Date().toISOString(),
    seen: flags?.has('\\Seen') ?? false,
    starred: flags?.has('\\Flagged') ?? false,
    labels: flags ? [...flags].filter((flag) => !SYSTEM_IMAP_FLAGS.has(flag)) : [],
    uid,
    // An outbound message only learns its delivery later, from a bounce.
    deliveryStatus: 'unknown',
    deliveryDetail: null,
  };
}

function normaliseReferences(references: ParsedMail['references']): string[] {
  if (!references) return [];
  return Array.isArray(references) ? references : [references];
}

function toAddresses(field: AddressObject | AddressObject[] | undefined): MailAddress[] {
  if (!field) return [];
  const objects = Array.isArray(field) ? field : [field];

  return objects.flatMap((object) =>
    (object.value ?? [])
      .filter((entry) => Boolean(entry.address))
      .map((entry) => ({ address: entry.address!.toLowerCase(), name: entry.name || null })),
  );
}

/** Metadata only: the bytes stay on the server until something asks for them. */
function toAttachments(parsed: ParsedMail): MailAttachment[] {
  // By position, not cid: cid is absent on ordinary attachments and not unique across messages.
  return (parsed.attachments ?? []).map((attachment, index) => ({
    id: `${parsed.messageId ?? `uid-unknown`}#${index}`,
    filename: attachment.filename ?? `attachment-${index + 1}`,
    contentType: attachment.contentType ?? 'application/octet-stream',
    sizeBytes: attachment.size ?? 0,
    storageKey: null,
  }));
}

/** Only for servers with no SPECIAL-USE: a name match is a guess, and a wrong guess misfiles mail. */
function fallbackByName(
  listed: readonly { path: string }[],
  needles: readonly string[],
): string | null {
  const match = listed.find((folder) =>
    needles.some((needle) => folder.path.toLowerCase().includes(needle)),
  );
  return match?.path ?? null;
}
