import { Inject, Injectable } from '@nestjs/common';
import { ACTIVITY_LOG_REPOSITORY, type ActivityLogRepository } from './activity-log.repository';
import { ActivityLogService } from './activity-log.service';
import type { ActivityLogEntry, AuditLogQuery } from './activity-log.types';
import { AUDIT_VERBS, auditVerbOf, type AuditVerb } from './audit-verb';
import { USER_REPOSITORY } from './contexts/auth/session';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { csvDateTime, csvTable, humanize } from './readable-csv';
import { describeUserAgent } from './user-agent-label';

const MAX_PAGE_SIZE = 100;

/** Metadata keys that name the record, best first. A producer may set entityLabel itself. */
const LABEL_KEYS = [
  'entityLabel', 'registrationNumber', 'plateNumber', 'displayId', 'referenceNumber', 'reference',
  'name', 'fullName', 'title', 'imei', 'iccid', 'mobileNumber', 'email',
] as const;

/** A readable name for the record, as the producer described it when the event was recorded. */
export function entityLabelOf(entry: Pick<ActivityLogEntry, 'metadata'>): string | null {
  for (const key of LABEL_KEYS) {
    const value = entry.metadata?.[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}
const REPORT_MAX_ROWS = 5000;

/** Where the action came from, when the producer recorded it. */
export function accessOf(entry: Pick<ActivityLogEntry, 'metadata'>): { ipAddress: string | null; device: string | null } {
  const ip = entry.metadata?.['ipAddress'];
  const agent = entry.metadata?.['userAgent'];
  return {
    ipAddress: typeof ip === 'string' && ip.trim() ? ip : null,
    device: typeof agent === 'string' && agent.trim() ? describeUserAgent(agent) : null,
  };
}

/** The tenant audit screen's filters. The tenant always comes from the caller, never the query. */
export type TenantAuditFilters = Pick<AuditLogQuery, 'search' | 'verb' | 'entityType' | 'from' | 'to'>;

@Injectable()
export class TenantAuditLogUseCases {
  constructor(
    @Inject(ActivityLogService) private readonly activityLog: ActivityLogService,
    @Inject(ACTIVITY_LOG_REPOSITORY) private readonly repository: ActivityLogRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
  ) {}

  /** One page of events, and the totals for the same filters over every page. */
  async list(accessToken: string, filters: TenantAuditFilters, paging: { page?: number; limit?: number }) {
    const { tenantId } = await this.activityLog.tenantViewerForAccessToken(accessToken);
    const scoped: AuditLogQuery = { ...filters, tenantId };
    const page = Math.max(1, Math.floor(paging.page ?? 1));
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(paging.limit ?? 20)));

    const [items, total, categories, ...verbCounts] = await Promise.all([
      this.repository.queryAcrossTenants({ ...scoped, limit, offset: (page - 1) * limit }),
      this.repository.countAcrossTenants(scoped),
      this.repository.entityTypesForTenant(tenantId),
      ...AUDIT_VERBS.map((verb) =>
        filters.verb && filters.verb !== verb ? Promise.resolve(0) : this.repository.countAcrossTenants({ ...scoped, verb }),
      ),
    ]);

    return {
      status: true,
      message: 'success',
      data: {
        items: items.map((entry) => ({ ...entry, verb: auditVerbOf(entry.action), entityLabel: entityLabelOf(entry), ...accessOf(entry) })),
        total,
        page,
        limit,
        counts: Object.fromEntries(AUDIT_VERBS.map((verb, i) => [verb, verbCounts[i]])) as Record<AuditVerb, number>,
        categories,
      },
    };
  }

  /** The filtered events as a CSV people can read: names, labels and local times rather than ids and ISO stamps. */
  async report(accessToken: string, filters: TenantAuditFilters, timeZone: string): Promise<{ csv: string; rows: number }> {
    const { tenantId } = await this.activityLog.tenantViewerForAccessToken(accessToken);
    const entries = await this.repository.queryAcrossTenants({ ...filters, tenantId, limit: REPORT_MAX_ROWS });
    const names = await this.actorNames(entries);

    const csv = csvTable(
      ['Date & Time', 'User', 'Email', 'Role', 'Action', 'Activity', 'Category', 'Details', 'Record ID'],
      entries.map((entry) => {
        const actor = names.get(entry.actorId ?? '');
        const verb = auditVerbOf(entry.action);
        return [
          csvDateTime(entry.occurredAt, timeZone),
          entry.actorName || actor?.name || (entry.actorId ? 'Unknown user' : 'System'),
          entry.actorEmail || actor?.email || '',
          entry.actorRole ? humanize(entry.actorRole) : '',
          verb ? humanize(verb) : 'Other',
          humanize(entry.action),
          humanize(entry.entityType),
          entry.summary,
          entry.entityId,
        ];
      }),
    );
    return { csv, rows: entries.length };
  }

  /** Current names for actors whose entry predates name capture. One lookup per distinct actor. */
  private async actorNames(entries: ActivityLogEntry[]) {
    const ids = [...new Set(entries.filter((e) => e.actorId && !e.actorName).map((e) => e.actorId as string))];
    const found = await Promise.all(ids.map((id) => this.users.findById(id).catch(() => null)));
    return new Map(
      ids.map((id, i) => [id, { name: found[i]?.profile?.fullName?.trim() || null, email: found[i]?.email ?? null }]),
    );
  }
}
