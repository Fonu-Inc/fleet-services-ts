import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  getAuthOrm,
  SupportTicketAttachmentRecord,
} from '@auth/session/infrastructure/persistence/auth-orm';
import type {
  StoredSupportTicketAttachment,
  SupportTicketAttachmentRepository,
} from '../../domain/support-ticket-attachment.repository';

function toStored(r: SupportTicketAttachmentRecord): StoredSupportTicketAttachment {
  return {
    id: r.id,
    ticketId: r.ticketId,
    tenantId: r.tenantId,
    messageId: r.messageId,
    key: r.key,
    filename: r.filename,
    contentType: r.contentType,
    // BIGINT arrives as bigint; sizes are bounded by the upload limit, so number is lossless.
    sizeBytes: Number(r.sizeBytes),
    uploadedBy: r.uploadedBy,
    createdAt: r.createdAt,
  };
}

@Injectable()
export class MikroSupportTicketAttachmentRepository implements SupportTicketAttachmentRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findByTicketId(ticketId: string): Promise<StoredSupportTicketAttachment[]> {
    const orm = await getAuthOrm(this.config.db);
    const em = orm.em.fork();
    const records = await em.find(
      SupportTicketAttachmentRecord,
      { ticketId },
      { orderBy: { createdAt: 'asc' } },
    );
    return records.map(toStored);
  }

  async save(attachment: StoredSupportTicketAttachment): Promise<void> {
    const orm = await getAuthOrm(this.config.db);
    const em = orm.em.fork();
    await em.upsert(SupportTicketAttachmentRecord, attachment as unknown as SupportTicketAttachmentRecord);
  }
}
