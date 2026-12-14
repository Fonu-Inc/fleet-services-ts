import { EntitySchema } from '@mikro-orm/core';

export class TenantMailCredentialRecord {
  tenantId!: string;
  emailAddress!: string;
  displayName!: string | null;
  imapHost!: string;
  imapPort!: number;
  imapUsername!: string;
  imapPasswordCiphertext!: string;
  imapPasswordPreview!: string;
  imapSecure!: boolean;
  smtpHost!: string;
  smtpPort!: number;
  smtpUsername!: string;
  smtpPasswordCiphertext!: string;
  smtpPasswordPreview!: string;
  smtpSecure!: boolean;
  lastVerifiedAt!: Date | null;
  lastError!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const TenantMailCredentialRecordSchema =
  new EntitySchema<TenantMailCredentialRecord>({
    class: TenantMailCredentialRecord,
    tableName: 'tenant_mail_credentials',
    properties: {
      tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
      emailAddress: { fieldName: 'email_address', type: 'string', length: 255 },
      displayName: { fieldName: 'display_name', type: 'string', length: 255, nullable: true },
      imapHost: { fieldName: 'imap_host', type: 'string', length: 255 },
      imapPort: { fieldName: 'imap_port', type: 'number' },
      imapUsername: { fieldName: 'imap_username', type: 'string', length: 255 },
      imapPasswordCiphertext: { fieldName: 'imap_password_ciphertext', type: 'text' },
      imapPasswordPreview: { fieldName: 'imap_password_preview', type: 'string', length: 32 },
      imapSecure: { fieldName: 'imap_secure', type: 'boolean', defaultRaw: 'true' },
      smtpHost: { fieldName: 'smtp_host', type: 'string', length: 255 },
      smtpPort: { fieldName: 'smtp_port', type: 'number' },
      smtpUsername: { fieldName: 'smtp_username', type: 'string', length: 255 },
      smtpPasswordCiphertext: { fieldName: 'smtp_password_ciphertext', type: 'text' },
      smtpPasswordPreview: { fieldName: 'smtp_password_preview', type: 'string', length: 32 },
      smtpSecure: { fieldName: 'smtp_secure', type: 'boolean', defaultRaw: 'true' },
      lastVerifiedAt: { fieldName: 'last_verified_at', type: 'datetime', nullable: true },
      lastError: { fieldName: 'last_error', type: 'text', nullable: true },
      createdAt: { fieldName: 'created_at', type: 'datetime', defaultRaw: 'now()' },
      updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
    },
  });

export class MailThreadRecord {
  id!: string;
  tenantId!: string;
  subject!: string;
  participants!: unknown[];
  messageCount!: number;
  lastMessageAt!: Date;
  hasUnread!: boolean;
  updatedAt!: Date;
}

export const MailThreadRecordSchema = new EntitySchema<MailThreadRecord>({
  class: MailThreadRecord,
  tableName: 'tenant_mail_threads',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    id: { type: 'string', primary: true },
    subject: { type: 'string', length: 998 },
    participants: { type: 'json', defaultRaw: "'[]'" },
    messageCount: { fieldName: 'message_count', type: 'number', defaultRaw: '0' },
    lastMessageAt: { fieldName: 'last_message_at', type: 'datetime' },
    hasUnread: { fieldName: 'has_unread', type: 'boolean', defaultRaw: 'false' },
    updatedAt: { fieldName: 'updated_at', type: 'datetime', onUpdate: () => new Date(), defaultRaw: 'now()' },
  },
});

export class MailMessageRecord {
  id!: string;
  tenantId!: string;
  threadId!: string;
  messageId!: string;
  inReplyTo!: string | null;
  references!: unknown[];
  folder!: string;
  subject!: string;
  fromAddress!: unknown;
  toAddresses!: unknown[];
  ccAddresses!: unknown[];
  bccAddresses!: unknown[];
  bodyText!: string | null;
  bodyHtml!: string | null;
  attachments!: unknown[];
  sentAt!: Date;
  receivedAt!: Date;
  seen!: boolean;
  starred!: boolean;
  labels!: unknown[];
  uid!: number;
  deliveryStatus!: string;
  deliveryDetail!: string | null;
}

export const MailMessageRecordSchema = new EntitySchema<MailMessageRecord>({
  class: MailMessageRecord,
  tableName: 'tenant_mail_messages',
  properties: {
    id: { type: 'string', primary: true },
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, index: true },
    threadId: { fieldName: 'thread_id', type: 'string', index: true },
    messageId: { fieldName: 'message_id', type: 'string', length: 998 },
    inReplyTo: { fieldName: 'in_reply_to', type: 'string', length: 998, nullable: true },
    references: { type: 'json', defaultRaw: "'[]'" },
    folder: { type: 'string', length: 255 },
    subject: { type: 'string', length: 998 },
    fromAddress: { fieldName: 'from_address', type: 'json' },
    toAddresses: { fieldName: 'to_addresses', type: 'json', defaultRaw: "'[]'" },
    ccAddresses: { fieldName: 'cc_addresses', type: 'json', defaultRaw: "'[]'" },
    bccAddresses: { fieldName: 'bcc_addresses', type: 'json', defaultRaw: "'[]'" },
    bodyText: { fieldName: 'body_text', type: 'text', nullable: true },
    bodyHtml: { fieldName: 'body_html', type: 'text', nullable: true },
    attachments: { type: 'json', defaultRaw: "'[]'" },
    sentAt: { fieldName: 'sent_at', type: 'datetime' },
    receivedAt: { fieldName: 'received_at', type: 'datetime', defaultRaw: 'now()' },
    seen: { type: 'boolean', defaultRaw: 'false' },
    starred: { type: 'boolean', defaultRaw: 'false' },
    labels: { type: 'json', defaultRaw: "'[]'" },
    uid: { type: 'bigint', defaultRaw: '0' },
    deliveryStatus: { fieldName: 'delivery_status', type: 'string', length: 16, defaultRaw: "'unknown'" },
    deliveryDetail: { fieldName: 'delivery_detail', type: 'text', nullable: true },
  },
});

export class MailSyncStateRecord {
  tenantId!: string;
  folder!: string;
  lastUid!: number;
  lastSyncedAt!: Date | null;
  lastError!: string | null;
}

export const MailSyncStateRecordSchema = new EntitySchema<MailSyncStateRecord>({
  class: MailSyncStateRecord,
  tableName: 'tenant_mail_sync_state',
  properties: {
    tenantId: { fieldName: 'tenant_id', type: 'string', length: 64, primary: true },
    folder: { type: 'string', length: 255, primary: true },
    lastUid: { fieldName: 'last_uid', type: 'bigint', defaultRaw: '0' },
    lastSyncedAt: { fieldName: 'last_synced_at', type: 'datetime', nullable: true },
    lastError: { fieldName: 'last_error', type: 'text', nullable: true },
  },
});
