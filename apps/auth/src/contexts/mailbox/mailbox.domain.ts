// A mirror of a mailbox the tenant already owns: every message is something their IMAP server holds.

export type MailAddress = {
  address: string;
  name: string | null;
};

export type MailAttachment = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  /** Where the bytes live in object storage. Null until the body is fetched. */
  storageKey: string | null;
};

/** SMTP gives no delivery receipt, so "delivered" is never asserted. */
export type DeliveryStatus = 'unknown' | 'bounced';

export type MailMessage = {
  id: string;
  tenantId: string;
  threadId: string;
  /** Kept so attachment bytes can be fetched later. */
  uid: number;
  deliveryStatus: DeliveryStatus;
  deliveryDetail: string | null;
  messageId: string;
  inReplyTo: string | null;
  /** Ordered oldest first, as the References header carries it. */
  references: string[];
  folder: string;
  subject: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: MailAttachment[];
  sentAt: string;
  receivedAt: string;
  seen: boolean;
  starred: boolean;
  /** IMAP keyword flags other than the system ones, so labels work on any server, not only Gmail. */
  labels: string[];
};

export type MailThread = {
  id: string;
  tenantId: string;
  subject: string;
  participants: MailAddress[];
  messageCount: number;
  lastMessageAt: string;
  hasUnread: boolean;
};

/** Threads by References and In-Reply-To, never by subject: two unrelated "Re: invoice" mails are two conversations. */
export function resolveThreadId(
  message: Pick<MailMessage, 'messageId' | 'inReplyTo' | 'references'>,
  knownThreadByMessageId: ReadonlyMap<string, string>,
): string {
  for (const reference of message.references) {
    const thread = knownThreadByMessageId.get(reference);
    if (thread) return thread;
  }

  if (message.inReplyTo) {
    const thread = knownThreadByMessageId.get(message.inReplyTo);
    if (thread) return thread;
  }

  return message.references[0] ?? message.messageId;
}

export function participantsOf(messages: readonly MailMessage[]): MailAddress[] {
  const byAddress = new Map<string, MailAddress>();

  for (const message of messages) {
    for (const participant of [message.from, ...message.to, ...message.cc]) {
      const key = participant.address.toLowerCase();
      // Keep the first appearance that carries a name.
      const existing = byAddress.get(key);
      if (!existing || (!existing.name && participant.name)) {
        byAddress.set(key, { address: key, name: participant.name });
      }
    }
  }

  return [...byAddress.values()];
}

/** Bcc is left out of participants: showing it in a shared thread would disclose a blind copy. */
export function summariseThread(
  threadId: string,
  tenantId: string,
  messages: readonly MailMessage[],
): MailThread {
  const ordered = [...messages].sort((left, right) => left.sentAt.localeCompare(right.sentAt));

  return {
    id: threadId,
    tenantId,
    subject: ordered[0]?.subject ?? '(no subject)',
    participants: participantsOf(ordered),
    messageCount: ordered.length,
    lastMessageAt: ordered[ordered.length - 1]?.sentAt ?? new Date(0).toISOString(),
    hasUnread: ordered.some((message) => !message.seen),
  };
}

const BOUNCE_SENDERS = ['mailer-daemon', 'postmaster'];
const BOUNCE_REPORT_HINTS = [
  'delivery status notification',
  'undelivered mail returned to sender',
  'returned mail',
  'delivery has failed',
  'mail delivery failed',
];

export type BounceReport = {
  originalMessageId: string;
  reason: string;
};

/** A bounce is an ordinary email quoting the original; null for anything that is not a report. */
export function readBounceReport(message: MailMessage): BounceReport | null {
  if (!looksLikeDeliveryReport(message)) return null;

  const body = `${message.bodyText ?? ''}\n${message.bodyHtml ?? ''}`;
  const originalMessageId = quotedMessageId(body) ?? message.references[0] ?? message.inReplyTo;
  if (!originalMessageId) return null;

  return { originalMessageId, reason: failureReason(body) };
}

function looksLikeDeliveryReport(message: MailMessage): boolean {
  const sender = message.from.address.toLowerCase();
  if (BOUNCE_SENDERS.some((known) => sender.startsWith(known))) return true;

  const subject = message.subject.toLowerCase();
  return BOUNCE_REPORT_HINTS.some((hint) => subject.includes(hint));
}

// The header line only: any angle-bracketed text would also catch the recipient address.
function quotedMessageId(body: string): string | null {
  const match = body.match(/^\s*Message-I[Dd]:\s*(<[^>\s]+>)/m);
  return match?.[1] ?? null;
}

// The provider's own words: they say whether the address was wrong or the mailbox full.
function failureReason(body: string): string {
  const diagnostic = body.match(/^\s*Diagnostic-Code:\s*(.+)$/m)?.[1];
  if (diagnostic) return diagnostic.trim();

  const status = body.match(/^\s*Status:\s*(\d\.\d\.\d)/m)?.[1];
  return status ? `Delivery failed with status ${status}` : 'Delivery failed';
}
