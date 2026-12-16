import { EntitySchema } from "@mikro-orm/core";

export class ComplianceDocumentRecord {
  id!: string;
  tenantId!: string;
  vehicleId!: string | null;
  documentType!: string;
  documentName!: string;
  documentNumber?: string | null;
  issueDate!: string | null;
  expiryDate!: string | null;
  reminderDays!: number;
  fileUrl!: string | null;
  fileSize!: number | null;
  notes!: string | null;
  reminderSentAt!: Date | null;
  lastReminderOffset?: number | null;
  expiredAlertedAt?: Date | null;
  supersededAt!: Date | null;
  supersededById!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const ComplianceDocumentRecordSchema = new EntitySchema<ComplianceDocumentRecord>({
  class: ComplianceDocumentRecord,
  tableName: "fleet_compliance_documents",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleId: { type: "string", length: 255, nullable: true },
    documentType: { type: "string", length: 64 },
    documentName: { type: "string", length: 255 },
    documentNumber: { fieldName: "document_number", type: "string", length: 100, nullable: true },
    issueDate: { type: "string", length: 10, nullable: true },
    expiryDate: { type: "string", length: 10, nullable: true },
    reminderDays: { type: "integer", defaultRaw: "30" },
    fileUrl: { type: "string", length: 1024, nullable: true },
    fileSize: { type: "integer", nullable: true },
    notes: { type: "text", nullable: true },
    reminderSentAt: { type: "datetime", nullable: true },
    lastReminderOffset: { type: "integer", nullable: true },
    expiredAlertedAt: { type: "datetime", nullable: true },
    supersededAt: { type: "datetime", nullable: true },
    supersededById: { type: "string", length: 255, nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
});

export class DocumentRecord {
  id!: string;
  tenantId!: string;
  entityType!: string;
  entityId!: string;
  docType!: string;
  key!: string;
  filename!: string;
  contentType!: string;
  sizeBytes!: number;
  uploadedBy!: string;
  uploadedAt!: Date;
  expiresAt!: Date | null;
}

export const DocumentRecordSchema = new EntitySchema<DocumentRecord>({
  class: DocumentRecord,
  tableName: "fleet_documents",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64, index: true },
    entityType: { type: "string", length: 32 },
    entityId: { type: "string", length: 255 },
    docType: { type: "string", length: 32 },
    key: { type: "string", length: 1024 },
    filename: { type: "string", length: 255 },
    contentType: { type: "string", length: 255 },
    sizeBytes: { type: "integer", default: 0 },
    uploadedBy: { type: "string", length: 64 },
    uploadedAt: { type: "datetime", defaultRaw: "now()" },
    expiresAt: { type: "datetime", nullable: true },
  },
});

export class DocumentAccessLogRecord {
  id!: string;
  docId!: string;
  tenantId!: string;
  action!: string;
  userId!: string;
  ip!: string;
  at!: Date;
}

export const DocumentAccessLogRecordSchema = new EntitySchema<DocumentAccessLogRecord>({
  class: DocumentAccessLogRecord,
  tableName: "fleet_document_access_logs",
  properties: {
    id: { type: "string", primary: true },
    docId: { type: "string", length: 255, index: true },
    tenantId: { type: "string", length: 64, index: true },
    action: { type: "string", length: 32 },
    userId: { type: "string", length: 64 },
    ip: { type: "string", length: 64 },
    at: { type: "datetime", defaultRaw: "now()" },
  },
});
