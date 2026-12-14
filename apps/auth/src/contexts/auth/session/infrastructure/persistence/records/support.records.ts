import { EntitySchema } from '@mikro-orm/core';

export class SupportTicketRecord {
  id!: string;
  ticketNumber!: number;
  tenantId!: string;
  reporterType!: string;
  reporterId!: string | null;
  relatedTenantId!: string | null;
  relatedOrderId!: string | null;
  issueCode!: string | null;
  callbackPhone!: string | null;
  category!: string;
  subject!: string;
  description!: string;
  status!: string;
  priority!: string;
  channel!: string | null;
  otherChannel!: string | null;
  contextType!: string;
  contextId!: string | null;
  contextSnapshot!: Record<string, unknown> | null;
  escalatedTo!: string | null;
  escalatedReferenceId!: string | null;
  escalationNotes!: string | null;
  escalatedAt!: Date | null;
  escalatedBy!: string | null;
  assignedTo!: string | null;
  createdBy!: string;
  resolvedAt!: Date | null;
  closedAt!: Date | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const SupportTicketRecordSchema = new EntitySchema<SupportTicketRecord>({
  class: SupportTicketRecord,
  tableName: 'support_tickets',
  properties: {
    id: { type: 'string', primary: true },
    ticketNumber: { type: 'bigint', fieldName: 'ticket_number', unique: true },
    tenantId: { type: 'string', length: 64, fieldName: 'tenant_id' },
    reporterType: { type: 'string', length: 16, default: 'tenant_user', fieldName: 'reporter_type' },
    reporterId: { type: 'string', length: 64, nullable: true, fieldName: 'reporter_id' },
    relatedTenantId: { type: 'string', length: 64, nullable: true, fieldName: 'related_tenant_id' },
    relatedOrderId: { type: 'string', length: 64, nullable: true, fieldName: 'related_order_id' },
    issueCode: { type: 'string', length: 64, nullable: true, fieldName: 'issue_code' },
    callbackPhone: { type: 'string', length: 20, nullable: true, fieldName: 'callback_phone' },
    category: { type: 'string', length: 32, default: 'other' },
    subject: { type: 'string', length: 255 },
    description: { type: 'text' },
    status: { type: 'string', length: 32, default: 'open' },
    priority: { type: 'string', length: 16, default: 'medium' },
    channel: { type: 'string', length: 16, nullable: true, fieldName: 'channel' },
    otherChannel: { type: 'string', length: 255, nullable: true, fieldName: 'other_channel' },
    contextType: { type: 'string', length: 16, default: 'none', fieldName: 'context_type' },
    contextId: { type: 'string', length: 64, nullable: true, fieldName: 'context_id' },
    contextSnapshot: { type: 'json', nullable: true, fieldName: 'context_snapshot' },
    escalatedTo: { type: 'string', length: 32, nullable: true, fieldName: 'escalated_to' },
    escalatedReferenceId: { type: 'string', length: 128, nullable: true, fieldName: 'escalated_reference_id' },
    escalationNotes: { type: 'text', nullable: true, fieldName: 'escalation_notes' },
    escalatedAt: { type: 'datetime', nullable: true, fieldName: 'escalated_at' },
    escalatedBy: { type: 'string', length: 64, nullable: true, fieldName: 'escalated_by' },
    assignedTo: { type: 'string', length: 64, nullable: true, fieldName: 'assigned_to' },
    createdBy: { type: 'string', length: 64, fieldName: 'created_by' },
    resolvedAt: { type: 'datetime', nullable: true, fieldName: 'resolved_at' },
    closedAt: { type: 'datetime', nullable: true, fieldName: 'closed_at' },
    createdAt: { type: 'datetime', defaultRaw: 'now()', fieldName: 'created_at' },
    updatedAt: { type: 'datetime', defaultRaw: 'now()', onUpdate: () => new Date(), fieldName: 'updated_at' },
  },
});

export class SupportMessageRecord {
  id!: string;
  ticketId!: string;
  senderId!: string;
  senderName!: string | null;
  senderRole!: string;
  message!: string;
  isInternal!: boolean;
  createdAt!: Date;
}

export const SupportMessageRecordSchema = new EntitySchema<SupportMessageRecord>({
  class: SupportMessageRecord,
  tableName: 'support_messages',
  properties: {
    id: { type: 'string', primary: true },
    ticketId: { type: 'string', length: 64, fieldName: 'ticket_id' },
    senderId: { type: 'string', length: 64, fieldName: 'sender_id' },
    senderName: { type: 'string', length: 160, nullable: true, fieldName: 'sender_name' },
    senderRole: { type: 'string', length: 32, fieldName: 'sender_role' },
    message: { type: 'text' },
    isInternal: { type: 'boolean', default: false, fieldName: 'is_internal' },
    createdAt: { type: 'datetime', defaultRaw: 'now()', fieldName: 'created_at' },
  },
});

export class SupportTicketAttachmentRecord {
  id!: string;
  ticketId!: string;
  tenantId!: string;
  messageId!: string | null;
  key!: string;
  filename!: string;
  contentType!: string;
  sizeBytes!: number;
  uploadedBy!: string;
  createdAt!: Date;
}

export const SupportTicketAttachmentRecordSchema = new EntitySchema<SupportTicketAttachmentRecord>({
  class: SupportTicketAttachmentRecord,
  tableName: 'support_ticket_attachments',
  properties: {
    id: { type: 'string', primary: true },
    ticketId: { type: 'string', length: 64, fieldName: 'ticket_id' },
    tenantId: { type: 'string', length: 64, fieldName: 'tenant_id' },
    messageId: { type: 'string', length: 64, nullable: true, fieldName: 'message_id' },
    key: { type: 'string', length: 512 },
    filename: { type: 'string', length: 255 },
    contentType: { type: 'string', length: 128, fieldName: 'content_type' },
    sizeBytes: { type: 'bigint', fieldName: 'size_bytes' },
    uploadedBy: { type: 'string', length: 64, fieldName: 'uploaded_by' },
    createdAt: { type: 'datetime', defaultRaw: 'now()', fieldName: 'created_at' },
  },
});

export class SupportTicketCsatRecord {
  id!: string;
  ticketId!: string;
  tenantId!: string;
  userId!: string;
  rating!: number;
  comment!: string | null;
  wouldRecommend!: boolean | null;
  createdAt!: Date;
}

export const SupportTicketCsatRecordSchema = new EntitySchema<SupportTicketCsatRecord>({
  class: SupportTicketCsatRecord,
  tableName: 'support_ticket_csat',
  properties: {
    id: { type: 'string', length: 64, primary: true },
    ticketId: { type: 'string', length: 64, fieldName: 'ticket_id', unique: true },
    tenantId: { type: 'string', length: 64, fieldName: 'tenant_id' },
    userId: { type: 'string', length: 64, fieldName: 'user_id' },
    rating: { type: 'smallint' },
    comment: { type: 'text', nullable: true },
    wouldRecommend: { type: 'boolean', nullable: true, fieldName: 'would_recommend' },
    createdAt: { type: 'datetime', defaultRaw: 'now()', fieldName: 'created_at' },
  },
});
