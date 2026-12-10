import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import type { UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import type { InstallerTicketFiles } from '@auth/installation/domain/ports/installer-ticket-files.port';
import { evidenceFileName } from '@auth/installation/domain/installation-evidence';
import { scanRefusal, type TicketFileScanner } from '@auth/support/domain/ports/ticket-file-scanner.port';
import { ALLOWED_TICKET_ATTACHMENT_TYPES, MAX_TICKET_ATTACHMENT_BYTES } from '@auth/support/domain/support-ticket-attachment.errors';
import type {
  StoredSupportTicketAttachment,
  SupportTicketAttachmentRepository,
} from '@auth/support/domain/support-ticket-attachment.repository';
import type { StoredSupportMessage, SupportMessageRepository } from '@auth/support/domain/support-message.repository';
import type { StoredSupportTicket } from '@auth/support/domain/support-ticket.repository';

export const MAX_TICKET_FILES = 5;
const CLOSED = new Set(['resolved', 'closed']);

export type TicketFileDeps = {
  files: InstallerTicketFiles;
  scanner: TicketFileScanner;
  attachments: SupportTicketAttachmentRepository;
  scanRequired: boolean;
};

/**
 * Attachments on installer and device partner tickets: same types and size cap as tenant tickets, kept in
 * private storage that no customer's quota pays for. Every file is checked before any is stored.
 */
export async function storeTicketFiles(
  deps: TicketFileDeps,
  input: { folder: string; ticketId: string; messageId: string | null; uploadedBy: string; files: UploadedDocumentFile[]; now: Date },
): Promise<StoredSupportTicketAttachment[]> {
  if (input.files.length > MAX_TICKET_FILES) throw new OnboardingValidationError('files', `Attach up to ${MAX_TICKET_FILES} files`);
  for (const file of input.files) {
    if (!(ALLOWED_TICKET_ATTACHMENT_TYPES as readonly string[]).includes(file.mimetype)) {
      throw new OnboardingValidationError('files', `${file.originalname}: images, PDF, Word, Excel, CSV or text files only`);
    }
    if (file.size > MAX_TICKET_ATTACHMENT_BYTES) throw new OnboardingValidationError('files', `${file.originalname} is over 10 MB`);
    const refusal = scanRefusal(await deps.scanner.scan(file.originalname, file.mimetype, file.buffer), deps.scanRequired);
    if (refusal) throw new OnboardingValidationError('files', `${file.originalname} was refused: ${refusal}`);
  }
  const saved: StoredSupportTicketAttachment[] = [];
  for (const file of input.files) {
    const id = randomUUID();
    const key = `auth/support-tickets/${input.folder}/${input.ticketId}/${id}`;
    await deps.files.store(key, { buffer: file.buffer, mimeType: file.mimetype });
    const attachment: StoredSupportTicketAttachment = {
      id, ticketId: input.ticketId, tenantId: SYSTEM_TENANT_ID, messageId: input.messageId, key,
      filename: evidenceFileName(file.originalname, extname(file.originalname).toLowerCase()),
      contentType: file.mimetype, sizeBytes: file.size, uploadedBy: input.uploadedBy, createdAt: input.now,
    };
    await deps.attachments.save(attachment);
    saved.push(attachment);
  }
  return saved;
}

/** The reporter's reply; a resolved or closed ticket takes none. */
export function reporterReply(ticket: StoredSupportTicket, sender: { userId: string; name: string; role: string }, body: unknown, now: Date): StoredSupportMessage {
  if (CLOSED.has(ticket.status)) throw new OnboardingValidationError('message', 'This ticket is closed. Raise a new one if you still need help.');
  const message = String(body ?? '').trim();
  if (message.length < 1 || message.length > 5000) throw new OnboardingValidationError('message', 'message must be between 1 and 5000 characters');
  return {
    id: randomUUID(), ticketId: ticket.id, senderId: sender.userId, senderName: sender.name, senderRole: sender.role,
    message, isInternal: false, createdAt: now,
  };
}

/** The conversation as the reporter sees it: no internal notes, each message marked as theirs or the desk's. */
export function threadView(messages: StoredSupportMessage[], reporterUserId: string | null, attachments: StoredSupportTicketAttachment[]) {
  return messages
    .filter((m) => !m.isInternal)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((m) => ({
      id: m.id,
      author: m.senderId === reporterUserId ? ('reporter' as const) : ('support' as const),
      senderName: m.senderName,
      body: m.message,
      createdAt: m.createdAt.toISOString(),
      attachments: attachments.filter((a) => a.messageId === m.id).map((a) => ({ id: a.id, fileName: a.filename, size: a.sizeBytes, mimeType: a.contentType })),
    }));
}

/** What happened to the ticket, from the timestamps it keeps: raised, every message, resolved and closed. */
export function ticketHistory(ticket: StoredSupportTicket, messages: StoredSupportMessage[], reporterUserId: string | null) {
  const events = [
    { type: 'raised', at: ticket.createdAt },
    ...messages.filter((m) => !m.isInternal).map((m) => ({ type: m.senderId === reporterUserId ? 'reporter_replied' : 'support_replied', at: m.createdAt })),
    ...(ticket.escalatedAt ? [{ type: 'escalated', at: ticket.escalatedAt }] : []),
    ...(ticket.resolvedAt ? [{ type: 'resolved', at: ticket.resolvedAt }] : []),
    ...(ticket.closedAt ? [{ type: 'closed', at: ticket.closedAt }] : []),
  ];
  return events.sort((a, b) => a.at.getTime() - b.at.getTime()).map((e) => ({ type: e.type, at: e.at.toISOString() }));
}
