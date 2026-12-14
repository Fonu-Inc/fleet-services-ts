import { EntitySchema } from "@mikro-orm/core";

export class AlertRecord {
  id!: string;
  tenantId!: string;
  type!: string;
  severity!: string;
  status!: string;
  vehicleId!: string | null;
  driverId!: string | null;
  jobId!: string | null;
  details!: Record<string, unknown>;
  triggeredAt!: Date;
  acknowledgedAt!: Date | null;
  resolvedAt!: Date | null;
  escalatedAt!: Date | null;
  acknowledgedBy!: string | null;
  resolvedBy!: string | null;
  createdAt!: Date;
}

export const AlertRecordSchema = new EntitySchema<AlertRecord>({
  class: AlertRecord,
  tableName: "fleet_alerts",
  properties: {
    id: { type: "string", primary: true, length: 255 },
    tenantId: { type: "string", length: 64 },
    type: { type: "string", length: 128 },
    severity: { type: "string", length: 16 },
    status: { type: "string", length: 16 },
    vehicleId: { type: "string", length: 255, nullable: true },
    driverId: { type: "string", length: 255, nullable: true },
    jobId: { type: "string", length: 255, nullable: true },
    details: { type: "json" },
    triggeredAt: { type: "datetime" },
    acknowledgedAt: { type: "datetime", nullable: true },
    resolvedAt: { type: "datetime", nullable: true },
    escalatedAt: { type: "datetime", nullable: true },
    acknowledgedBy: { type: "string", length: 255, nullable: true },
    resolvedBy: { type: "string", length: 255, nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
  },
});

export class AuditLogRecord {
  id!: string;
  tenantId!: string;
  entityType!: string;
  entityId!: string;
  action!: string;
  actorId!: string;
  metadata!: Record<string, unknown>;
  occurredAt!: Date;
  seq!: number;
  prevHash!: string;
  rowHash!: string;
}

export const AuditLogRecordSchema = new EntitySchema<AuditLogRecord>({
  class: AuditLogRecord,
  tableName: "fleet_audit_logs",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64, index: true },
    entityType: { type: "string", length: 64 },
    entityId: { type: "string", length: 255 },
    action: { type: "string", length: 128 },
    actorId: { type: "string", length: 64 },
    metadata: { type: "json" },
    occurredAt: { type: "datetime", defaultRaw: "now()" },
    seq: { type: "bigint", defaultRaw: "nextval('fleet_audit_logs_seq_seq')" },
    prevHash: { fieldName: "prev_hash", type: "string", length: 64 },
    rowHash: { fieldName: "row_hash", type: "string", length: 64 },
  },
});

export class ShareLinkRecord {
  id!: string;
  tenantId!: string;
  vehicleId!: string;
  jobId?: string | null;
  tokenHash!: string;
  createdBy!: string;
  createdAt!: Date;
  expiresAt!: Date;
  revokedAt?: Date | null;
  lastViewedAt?: Date | null;
  viewCount!: number;
  holdCause?: string | null;
  heldAt?: Date | null;
  holdReason?: string | null;
}

export const ShareLinkRecordSchema = new EntitySchema<ShareLinkRecord>({
  class: ShareLinkRecord,
  tableName: "fleet_tracking_share_links",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleId: { type: "string", length: 64 },
    jobId: { type: "string", length: 64, nullable: true },
    tokenHash: { type: "string", length: 128 },
    createdBy: { type: "string", length: 64 },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    expiresAt: { type: "datetime" },
    revokedAt: { type: "datetime", nullable: true },
    lastViewedAt: { type: "datetime", nullable: true },
    viewCount: { type: "integer", defaultRaw: "0" },
    holdCause: { fieldName: "hold_cause", type: "string", length: 16, nullable: true },
    heldAt: { fieldName: "held_at", type: "datetime", nullable: true },
    holdReason: { fieldName: "hold_reason", type: "text", nullable: true },
  },
  indexes: [
    { properties: ["tokenHash"], options: { unique: true } },
    { properties: ["tenantId", "vehicleId"] },
    { properties: ["jobId"] },
    { properties: ["expiresAt"] },
  ],
});
