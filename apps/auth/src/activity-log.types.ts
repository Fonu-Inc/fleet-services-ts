import type { AuditCategory, AuditOutcome, AuditSeverity } from "./audit-classification";
import type { AuditVerb } from "./audit-verb";

export type ActivityLogMetadata = Record<string, unknown>;

export type ActivityLogEntry = {
  id: string;
  tenantId: string;
  service: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  actorId: string | null;
  actorRole: string | null;
  /** As they were when the action happened, not as they are now. */
  actorName: string | null;
  actorEmail: string | null;
  tenantName: string | null;
  metadata: ActivityLogMetadata;
  occurredAt: string;
  recordedAt: string;
  /** Set at write time (audit-classification.ts); absent only on entries built outside the service. */
  category?: AuditCategory;
  severity?: AuditSeverity;
  outcome?: AuditOutcome;
};

export type ActivityLogQuery = {
  service?: string;
  entityType?: string;
  entityId?: string;
  action?: string;
  actorId?: string;
  from?: Date;
  to?: Date;
  limit?: number;
};

/**
 * The cross-tenant audit screen. Separate from ActivityLogQuery because that
 * one is always scoped to a single tenant and this one deliberately is not.
 */
export type AuditLogQuery = {
  /** One entry, for a deep link to it. */
  id?: string;
  tenantId?: string;
  /** Matches an actor id, name or email — the screen offers one box for all three. */
  actor?: string;
  action?: string;
  /** Actions left out, such as delivery bookkeeping a tenant never did itself. */
  excludeActions?: string[];
  entityType?: string;
  /** One record's own history, for a detail screen's timeline. */
  entityId?: string;
  service?: string;
  from?: Date;
  to?: Date;
  /** Free text across every displayed field. */
  search?: string;
  /** Create, update or delete, read off the action's last segment (see audit-verb.ts). */
  verb?: AuditVerb;
  /** Any of these; the admin screen's tabs are sets of categories. */
  categories?: AuditCategory[];
  severity?: AuditSeverity;
  outcome?: AuditOutcome;
  limit?: number;
  /** Rows to skip, for paging; newest first. */
  offset?: number;
};

/** The distinct values behind the filter panel's dropdowns. */
export type AuditFilterOptions = {
  tenants: Array<{ tenantId: string; tenantName: string | null }>;
  actions: string[];
  resourceTypes: string[];
  services: string[];
  /** Everyone who has acted, by email (the actor filter matches id, name or email). */
  actors: Array<{ email: string; name: string | null }>;
  /** Only the values present in the trail, so no option matches nothing. */
  categories: AuditCategory[];
  severities: AuditSeverity[];
  outcomes: AuditOutcome[];
};
