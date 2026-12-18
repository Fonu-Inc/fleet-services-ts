import { Inject, Injectable } from '@nestjs/common';
import { ACTIVITY_LOG_REPOSITORY, type ActivityLogRepository } from './activity-log.repository';
import { ActivityLogService } from './activity-log.service';
import type { ActivityLogEntry, AuditLogQuery } from './activity-log.types';
import { AUDIT_VERBS, auditVerbOf, type AuditVerb } from './audit-verb';
import { USER_REPOSITORY } from './contexts/auth/session';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { FleetFactsService } from './fleet-facts.service';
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

export const SYSTEM_ACTOR_NAME = 'FleetPro (automatic)';

/** Entries the platform recorded on its own, with no person behind them. */
export function isSystemActor(entry: Pick<ActivityLogEntry, 'actorId' | 'actorRole'>): boolean {
  return !entry.actorId || entry.actorId === 'system' || entry.actorRole === 'system';
}

/** Delivery bookkeeping the platform records for itself; nobody in the tenant did it. */
export const TENANT_HIDDEN_ACTIONS = ['message.delivery.updated'];

export type RecordReferenceType = 'vehicle' | 'driver' | 'user';
export type RecordReference = { type: RecordReferenceType; id: string; label: string | null };

/** Metadata keys that hold another record's id, and what kind of record. */
const REFERENCE_KEYS: Record<string, RecordReferenceType> = {
  vehicleId: 'vehicle',
  assignedVehicleId: 'vehicle',
  driverId: 'driver',
  assignedDriverId: 'driver',
  userId: 'user',
  targetUserId: 'user',
  invitedBy: 'user',
};

const ENTITY_REFERENCE_TYPES: Record<string, RecordReferenceType> = {
  vehicle: 'vehicle',
  driver: 'driver',
  user: 'user',
};

type ReferenceLabels = Record<RecordReferenceType, Map<string, string>> & { alert?: Map<string, string> };

const ALERT_ACTION_PREFIX: Record<string, string> = {
  'alert.acknowledged': 'Acknowledged',
  'alert.resolved': 'Resolved',
};

/** What happened, in words: an alert reads as its headline ("Lexus RX350 APP178JS was speeding at 56 km/h"). */
export function summaryOf(entry: ActivityLogEntry, labels: ReferenceLabels): string {
  const headline = entry.entityType === 'alert' ? labels.alert?.get(entry.entityId) : undefined;
  if (!headline) return entry.summary;
  const prefix = ALERT_ACTION_PREFIX[entry.action];
  return prefix ? `${prefix}: ${headline}` : headline;
}

function metadataReferences(entry: Pick<ActivityLogEntry, 'metadata'>): Array<[string, RecordReferenceType, string]> {
  return Object.entries(REFERENCE_KEYS).flatMap(([key, type]) => {
    const value = entry.metadata?.[key];
    return typeof value === 'string' && value.trim() ? [[key, type, value.trim()] as [string, RecordReferenceType, string]] : [];
  });
}

/** The record's current name: vehicles and drivers from fleet, people from auth, an alert by its vehicle. */
export function recordLabelOf(entry: ActivityLogEntry, labels: ReferenceLabels): string | null {
  const own = ENTITY_REFERENCE_TYPES[entry.entityType];
  const current = own ? labels[own].get(entry.entityId) : undefined;
  if (current) return current;
  if (entry.entityType === 'alert') {
    const vehicleId = entry.metadata?.['vehicleId'];
    const vehicle = typeof vehicleId === 'string' ? labels.vehicle.get(vehicleId) : undefined;
    if (vehicle) return vehicle;
  }
  return entityLabelOf(entry);
}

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
    @Inject(FleetFactsService) private readonly fleetFacts: FleetFactsService,
  ) {}

  /** One page of events, and the totals for the same filters over every page. */
  async list(accessToken: string, filters: TenantAuditFilters, paging: { page?: number; limit?: number }) {
    const { tenantId } = await this.activityLog.tenantViewerForAccessToken(accessToken);
    const scoped: AuditLogQuery = { ...filters, tenantId, excludeActions: TENANT_HIDDEN_ACTIONS };
    const page = Math.max(1, Math.floor(paging.page ?? 1));
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(paging.limit ?? 20)));

    const [items, total, categories, ...verbCounts] = await Promise.all([
      this.repository.queryAcrossTenants({ ...scoped, limit, offset: (page - 1) * limit }),
      this.repository.countAcrossTenants(scoped),
      this.repository.entityTypesForTenant(tenantId, TENANT_HIDDEN_ACTIONS),
      ...AUDIT_VERBS.map((verb) =>
        filters.verb && filters.verb !== verb ? Promise.resolve(0) : this.repository.countAcrossTenants({ ...scoped, verb }),
      ),
    ]);

    const labels = await this.referenceLabels(tenantId, items);

    return {
      status: true,
      message: 'success',
      data: {
        items: items.map((entry) => ({
          ...entry,
          summary: summaryOf(entry, labels),
          verb: auditVerbOf(entry.action),
          entityLabel: entityLabelOf(entry),
          recordLabel: recordLabelOf(entry, labels),
          systemActor: isSystemActor(entry),
          references: Object.fromEntries(metadataReferences(entry).map(([key, type, id]): [string, RecordReference] => [
            key,
            { type, id, label: labels[type].get(id) ?? null },
          ])),
          ...accessOf(entry),
        })),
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
    const entries = await this.repository.queryAcrossTenants({
      ...filters, tenantId, excludeActions: TENANT_HIDDEN_ACTIONS, limit: REPORT_MAX_ROWS,
    });
    const names = await this.actorNames(entries);

    const csv = csvTable(
      ['Date & Time', 'User', 'Email', 'Role', 'Action', 'Activity', 'Category', 'Details', 'Record ID'],
      entries.map((entry) => {
        const actor = names.get(entry.actorId ?? '');
        const verb = auditVerbOf(entry.action);
        return [
          csvDateTime(entry.occurredAt, timeZone),
          isSystemActor(entry) ? SYSTEM_ACTOR_NAME : entry.actorName || actor?.name || 'Unknown user',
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

  /** Current names of every vehicle, driver and person the page mentions: one fleet call and one user query. */
  private async referenceLabels(tenantId: string, entries: ActivityLogEntry[]): Promise<ReferenceLabels> {
    const ids: Record<RecordReferenceType, Set<string>> = { vehicle: new Set(), driver: new Set(), user: new Set() };
    const alertIds = new Set<string>();
    for (const entry of entries) {
      if (entry.entityType === 'alert') alertIds.add(entry.entityId);
      const own = ENTITY_REFERENCE_TYPES[entry.entityType];
      if (own) ids[own].add(entry.entityId);
      for (const [, type, id] of metadataReferences(entry)) ids[type].add(id);
    }
    const [fleet, users] = await Promise.all([
      this.fleetFacts.recordLabels(tenantId, { vehicleIds: [...ids.vehicle], driverIds: [...ids.driver], alertIds: [...alertIds] }),
      ids.user.size ? this.users.findAllByTenant(tenantId).catch(() => []) : Promise.resolve([]),
    ]);
    const people = new Map(users
      .filter((user) => ids.user.has(user.id))
      .map((user) => [user.id, user.profile?.fullName?.trim() || user.email]));
    return { vehicle: fleet.vehicles, driver: fleet.drivers, user: people, alert: fleet.alerts };
  }

  /** Current names for actors whose entry predates name capture. One lookup per distinct actor. */
  private async actorNames(entries: ActivityLogEntry[]) {
    const ids = [...new Set(entries.filter((e) => e.actorId && !e.actorName && !isSystemActor(e)).map((e) => e.actorId as string))];
    const found = await Promise.all(ids.map((id) => this.users.findById(id).catch(() => null)));
    return new Map(
      ids.map((id, i) => [id, { name: found[i]?.profile?.fullName?.trim() || null, email: found[i]?.email ?? null }]),
    );
  }
}
