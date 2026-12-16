import { lagosDayOffset, lagosToday } from "./utils/lagos-date";

export type ComplianceDocumentStatus = "valid" | "expiring" | "expired";

export type StoredComplianceDocument = {
  id: string;
  tenantId: string;
  vehicleId: string | null;
  documentType: string;
  documentName: string;
  documentNumber?: string | null;
  issueDate: string | null;
  expiryDate: string | null;
  reminderDays: number;
  fileUrl: string | null;
  fileSize: number | null;
  notes: string | null;
  reminderSentAt: Date | null;
  /** The reminder step (30, 14, 7 or 1 days) last sent for this expiry. */
  lastReminderOffset?: number | null;
  expiredAlertedAt?: Date | null;
  supersededAt: Date | null;
  supersededById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ComplianceDocumentFilters = {
  vehicleId?: string;
  /**
   * The vehicle set an owner-operator is allowed to see. When present,
   * results are restricted to these ids regardless of `vehicleId` — set by
   * the controller from the caller's own identity, never from a request param.
   */
  vehicleIds?: string[];
  documentType?: string;
  status?: ComplianceDocumentStatus;
  search?: string;
  issueDateFrom?: string;
  issueDateTo?: string;
  expiryDateFrom?: string;
  expiryDateTo?: string;
  /**
   * Superseded documents are hidden unless asked for. A renewal keeps the old
   * record so it can be produced later, but it is history, not current state.
   */
  includeSuperseded?: boolean;
};

export interface ComplianceDocumentRepository {
  save(doc: StoredComplianceDocument): Promise<void>;
  findById(id: string, tenantId: string): Promise<StoredComplianceDocument | null>;
  findAllByTenant(tenantId: string, filters?: ComplianceDocumentFilters): Promise<StoredComplianceDocument[]>;
  deleteById(id: string, tenantId: string): Promise<void>;
  /**
   * Current documents expiring within 30 days whose reminder step is below the
   * last one sent, across every tenant. Deliberately cross-tenant: the reminder
   * sweep is a background job, never reachable through a tenant-facing request.
   */
  findDueForReminder(today: string): Promise<StoredComplianceDocument[]>;
  /** Stamps the step sent so each step is announced once per expiry. */
  markReminded(reminders: { id: string; offset: number }[], sentAt: Date): Promise<void>;
  /** Current vehicle documents that expired before `today` and have raised no alert. */
  findExpiredUnalerted(today: string): Promise<StoredComplianceDocument[]>;
  markExpiredAlerted(ids: string[], at: Date): Promise<void>;
}

export const REMINDER_STEPS = [30, 14, 7, 1] as const;

export function daysUntil(expiryDate: string, today: string): number {
  return Math.round((Date.parse(`${expiryDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** The smallest step at or above the days left, so a missed step is caught up by the next sweep. Null outside 0..30 days. */
export function reminderStep(daysLeft: number): number | null {
  if (daysLeft < 0 || daysLeft > REMINDER_STEPS[0]) return null;
  return [...REMINDER_STEPS].reverse().find((step) => daysLeft <= step) ?? null;
}

/** The step to send now, or null when it was already sent. */
export function dueReminderStep(doc: Pick<StoredComplianceDocument, "expiryDate" | "supersededAt" | "lastReminderOffset">, today: string): number | null {
  if (!doc.expiryDate || doc.supersededAt) return null;
  const step = reminderStep(daysUntil(doc.expiryDate, today));
  if (step === null) return null;
  return doc.lastReminderOffset != null && step >= doc.lastReminderOffset ? null : step;
}

export function isExpiredUnalerted(doc: Pick<StoredComplianceDocument, "vehicleId" | "expiryDate" | "supersededAt" | "expiredAlertedAt">, today: string): boolean {
  return !!doc.vehicleId && !!doc.expiryDate && !doc.supersededAt && doc.expiryDate < today && !doc.expiredAlertedAt;
}

/** Reminder and alert stamps belong to one expiry; a new or superseded expiry starts clean. */
export const CLEARED_REMINDERS = { reminderSentAt: null, lastReminderOffset: null, expiredAlertedAt: null } as const;

export const COMPLIANCE_DOCUMENT_REPOSITORY = Symbol("COMPLIANCE_DOCUMENT_REPOSITORY");

/**
 * `reminderDays` is the platform-wide window set by a platform admin, not the
 * document's own `reminderDays` column. That column is retained for now but no
 * longer decides status, so the badge and the reminder email agree.
 */
export function statusFromExpiry(expiryDate: string | null, reminderDays: number): ComplianceDocumentStatus {
  if (!expiryDate) return "valid";
  if (expiryDate < lagosToday()) return "expired";
  if (expiryDate <= lagosDayOffset(reminderDays)) return "expiring";
  return "valid";
}

export function computeDocumentStatus(
  doc: StoredComplianceDocument,
  reminderDays: number,
): ComplianceDocumentStatus {
  return statusFromExpiry(doc.expiryDate, reminderDays);
}
