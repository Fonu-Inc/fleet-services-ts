import { Inject, Injectable } from '@nestjs/common';
import { ObjectStorageService } from '@shared/object-storage';
import { AppConfigService } from '@shared/config';
import { ID_GENERATOR } from '@auth/session';
import type { IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import {
  ALLOWED_TICKET_ATTACHMENT_TYPES,
  MAX_TICKET_ATTACHMENT_BYTES,
  TicketAttachmentRejectedByScannerError,
  TicketAttachmentTooLargeError,
  TicketAttachmentTypeNotAllowedError,
} from '../../domain/support-ticket-attachment.errors';
import { StorageQuotaService } from '../../../../storage-quota.service';
import type { StoredSupportTicketAttachment } from '../../domain/support-ticket-attachment.repository';
import {
  SUPPORT_TICKET_ATTACHMENT_REPOSITORY,
  type SupportTicketAttachmentRepository,
} from '../../domain/support-ticket-attachment.repository';
import { TICKET_FILE_SCANNER, scanRefusal, type TicketFileScanner } from '../../domain/ports/ticket-file-scanner.port';

export type TicketAttachmentUpload = {
  filename: string;
  contentType: string;
  buffer: Buffer;
};

/** Strips path separators, `..`, and control characters; keeps the name readable. */
function sanitizeDisplayFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const printable = Array.from(base)
    .filter((char) => {
      const code = char.charCodeAt(0);
      // Without a regex: a control-character class is easy to get wrong.
      return code > 0x1f && code !== 0x7f;
    })
    .join('');
  const cleaned = printable.replace(/\.\./g, '.').trim();
  return (cleaned || 'file').slice(0, 128);
}

/** The one place a ticket attachment is validated and stored, for new tickets and replies alike. */
@Injectable()
export class TicketAttachmentUploaderService {
  private readonly scanRequired: boolean;

  constructor(
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
    @Inject(StorageQuotaService) private readonly storageQuota: StorageQuotaService,
    @Inject(TICKET_FILE_SCANNER) private readonly scanner: TicketFileScanner,
    @Inject(SUPPORT_TICKET_ATTACHMENT_REPOSITORY)
    private readonly attachments: SupportTicketAttachmentRepository,
    @Inject(ID_GENERATOR) private readonly idGenerator: IdGenerator,
    @Inject(AppConfigService) config: AppConfigService,
  ) {
    this.scanRequired = config.fleet.documentScanRequired;
  }

  async upload(input: {
    tenantId: string;
    ticketId: string;
    messageId: string | null;
    uploadedBy: string;
    files: TicketAttachmentUpload[];
  }): Promise<StoredSupportTicketAttachment[]> {
    const saved: StoredSupportTicketAttachment[] = [];
    for (const file of input.files) {
      saved.push(await this.uploadOne(input, file));
    }
    return saved;
  }

  private async uploadOne(
    input: { tenantId: string; ticketId: string; messageId: string | null; uploadedBy: string },
    file: TicketAttachmentUpload,
  ): Promise<StoredSupportTicketAttachment> {
    if (file.buffer.byteLength > MAX_TICKET_ATTACHMENT_BYTES) {
      throw new TicketAttachmentTooLargeError(file.buffer.byteLength, MAX_TICKET_ATTACHMENT_BYTES);
    }
    const contentType = file.contentType.split(';')[0].trim().toLowerCase();
    if (!ALLOWED_TICKET_ATTACHMENT_TYPES.includes(contentType as never)) {
      throw new TicketAttachmentTypeNotAllowedError(file.contentType);
    }

    const verdict = await this.scanner.scan(file.filename, contentType, file.buffer);
    const refusal = scanRefusal(verdict, this.scanRequired);
    if (refusal) throw new TicketAttachmentRejectedByScannerError(refusal);

    // Checked before the bytes are written, so a refused upload leaves nothing to clean up.
    await this.storageQuota.assertRoomFor(input.tenantId, file.buffer.byteLength);

    const id = this.idGenerator.generate();
    // The client's filename never enters the key: path traversal and collisions.
    const key = `auth/support-tickets/${input.tenantId}/${input.ticketId}/${id}`;
    await this.storage.putObject({ key, body: file.buffer, contentType });
    await this.storageQuota.record(input.tenantId, 'support_tickets', file.buffer.byteLength);

    const attachment: StoredSupportTicketAttachment = {
      id,
      ticketId: input.ticketId,
      tenantId: input.tenantId,
      messageId: input.messageId,
      key,
      filename: sanitizeDisplayFilename(file.filename),
      contentType,
      sizeBytes: file.buffer.byteLength,
      uploadedBy: input.uploadedBy,
      createdAt: new Date(),
    };
    await this.attachments.save(attachment);
    return attachment;
  }
}
