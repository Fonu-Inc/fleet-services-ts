import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import type { RuleEntity, Violation, ViolationRule, ViolationSeverity, ViolationStatus, ViolationType } from "./violations.domain";

export type OwnedSubjects = { vehicleIds: readonly string[]; driverIds: readonly string[] };

/** Which violations a summary covers. `to` is exclusive; no `from` means since the first one. */
export type ViolationScope = {
  entity?: RuleEntity;
  from?: Date;
  to?: Date;
  vehicleId?: string;
  driverId?: string;
  owned?: OwnedSubjects;
};

export type SubjectColumn = "driver_id" | "vehicle_id";

/** One driver's or vehicle's violations in a scope; subjectId null groups the ones with no driver (or vehicle). */
export type SubjectTotals = {
  subjectId: string | null;
  total: number;
  bySeverity: Record<ViolationSeverity, number>;
  mostFrequent: ViolationType;
  lastAt: Date;
  lastRuleId: string;
  /** Driver name, or vehicle make and model. */
  name: string | null;
  plate: string | null;
  /** Distinct vehicles among them. */
  vehiclesInvolved: number;
};

/** Violations per subject and rule since each of `starts`, in the same order. */
export type RuleUse = { subjectId: string; ruleId: string; counts: number[] };

export type ViolationListRow = Violation & { driverName: string | null; vehiclePlate: string | null; vehicleName: string | null };

export type ViolationPageQuery = ViolationScope & { severity?: ViolationSeverity; type?: ViolationType; search?: string; offset: number; limit: number };

/** Violations per vehicle, driver, local day and type; `day` is YYYY-MM-DD in the zone asked for. */
export type ViolationDayCount = { vehicleId: string | null; driverId: string | null; day: string; type: ViolationType; count: number };

export interface ViolationsRepository {
  listRules(tenantId: string, entity?: RuleEntity): Promise<ViolationRule[]>;
  findRule(tenantId: string, id: string): Promise<ViolationRule | null>;
  saveRule(rule: ViolationRule): Promise<void>;
  deleteRule(tenantId: string, id: string): Promise<void>;
  /** Every tenant's active rules are few; the engine reads them per fix through a short cache. */
  listActiveRules(tenantId: string): Promise<ViolationRule[]>;
  /** Inserts unless a violation with the same rule, subject and dedupe key exists; true when inserted. */
  insertViolation(violation: Violation, dedupeKey: string): Promise<boolean>;
  subjectTotals(tenantId: string, scope: ViolationScope, subject: SubjectColumn): Promise<SubjectTotals[]>;
  ruleUse(tenantId: string, scope: ViolationScope, subject: SubjectColumn, starts: Date[]): Promise<RuleUse[]>;
  /** Newest first, with the driver's name and the vehicle's plate as they are now. */
  pageViolations(tenantId: string, query: ViolationPageQuery): Promise<{ items: ViolationListRow[]; total: number }>;
  findViolation(tenantId: string, id: string): Promise<Violation | null>;
  /** With owned, only violations on those vehicles or drivers. */
  countViolationsByRule(tenantId: string, since: Date, owned?: OwnedSubjects): Promise<Map<string, number>>;
  setViolationStatus(tenantId: string, id: string, status: ViolationStatus): Promise<Violation | null>;
  /** Counts in [from, to), cut on local days in `timeZone`. */
  dailyCounts(tenantId: string, from: Date, to: Date, timeZone: string): Promise<ViolationDayCount[]>;
  /** Marks a vehicle over a speeding rule's limit, returning when the unbroken run began. */
  startStreak(tenantId: string, ruleId: string, vehicleId: string, at: Date): Promise<Date>;
  endStreaks(tenantId: string, vehicleId: string, ruleIds: string[]): Promise<void>;
}

export const VIOLATIONS_REPOSITORY = Symbol("VIOLATIONS_REPOSITORY");

function ownedSubjectsSql(owned: OwnedSubjects): { sql: string; params: string[] } {
  const marks = (ids: readonly string[]) => ids.map(() => "?").join(", ");
  const parts = [
    owned.vehicleIds.length ? `vehicle_id in (${marks(owned.vehicleIds)})` : null,
    owned.driverIds.length ? `driver_id in (${marks(owned.driverIds)})` : null,
  ].filter(Boolean);
  return { sql: ` and (${parts.join(" or ")})`, params: [...owned.vehicleIds, ...owned.driverIds] };
}

function scopeSql(tenantId: string, s: ViolationScope): { sql: string; params: unknown[] } {
  const where = ["v.tenant_id = ?"];
  const params: unknown[] = [tenantId];
  const add = (clause: string, ...values: unknown[]) => {
    where.push(clause);
    params.push(...values);
  };
  if (s.entity) add("v.entity = ?", s.entity);
  if (s.from) add("v.occurred_at >= ?", s.from);
  if (s.to) add("v.occurred_at < ?", s.to);
  if (s.vehicleId) add("v.vehicle_id = ?", s.vehicleId);
  if (s.driverId) add("v.driver_id = ?", s.driverId);
  if (s.owned) {
    if (s.owned.vehicleIds.length === 0 && s.owned.driverIds.length === 0) where.push("false");
    else {
      const owned = ownedSubjectsSql(s.owned);
      where.push(owned.sql.replace(/^ and /, "").replace(/(vehicle_id|driver_id) in/g, "v.$1 in"));
      params.push(...owned.params);
    }
  }
  return { sql: where.join(" and "), params };
}

function inScope(v: Violation, tenantId: string, s: ViolationScope): boolean {
  if (v.tenantId !== tenantId || (s.entity && v.entity !== s.entity)) return false;
  if ((s.from && v.occurredAt < s.from) || (s.to && v.occurredAt >= s.to)) return false;
  if ((s.vehicleId && v.vehicleId !== s.vehicleId) || (s.driverId && v.driverId !== s.driverId)) return false;
  if (!s.owned) return true;
  return (v.vehicleId !== null && s.owned.vehicleIds.includes(v.vehicleId)) || (v.driverId !== null && s.owned.driverIds.includes(v.driverId));
}

type Row = Record<string, unknown>;

function json<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

function toRule(row: Row): ViolationRule {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    entity: row.entity as ViolationRule["entity"],
    name: String(row.name),
    description: row.description == null ? null : String(row.description),
    type: row.type as ViolationRule["type"],
    trigger: json(row.trigger, {}),
    scope: row.scope as ViolationRule["scope"],
    scopeIds: json(row.scope_ids, []),
    schedule: json(row.schedule, { mode: "always" }),
    severity: row.severity as ViolationRule["severity"],
    quota: Number(row.quota),
    quotaPeriod: row.quota_period as ViolationRule["quotaPeriod"],
    repeatThreshold: Number(row.repeat_threshold),
    notify: Boolean(row.notify),
    status: row.status as ViolationRule["status"],
    createdAt: new Date(row.created_at as string),
    updatedAt: new Date(row.updated_at as string),
  };
}

function toViolation(row: Row): Violation {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    ruleId: String(row.rule_id),
    ruleName: String(row.rule_name),
    entity: row.entity as Violation["entity"],
    type: row.type as Violation["type"],
    driverId: row.driver_id == null ? null : String(row.driver_id),
    vehicleId: row.vehicle_id == null ? null : String(row.vehicle_id),
    recordedValue: String(row.recorded_value),
    threshold: String(row.threshold),
    severity: row.severity as Violation["severity"],
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    occurredAt: new Date(row.occurred_at as string),
    status: row.status as Violation["status"],
    createdAt: new Date(row.created_at as string),
  };
}

@Injectable()
export class MikroViolationsRepository implements ViolationsRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async listRules(tenantId: string, entity?: RuleEntity): Promise<ViolationRule[]> {
    const rows = await this.query(
      `select * from violation_rules where tenant_id = ? ${entity ? "and entity = ?" : ""} order by created_at desc, id`,
      entity ? [tenantId, entity] : [tenantId],
    );
    return rows.map(toRule);
  }

  async findRule(tenantId: string, id: string): Promise<ViolationRule | null> {
    const [row] = await this.query(`select * from violation_rules where tenant_id = ? and id = ?`, [tenantId, id]);
    return row ? toRule(row) : null;
  }

  async saveRule(r: ViolationRule): Promise<void> {
    await this.query(
      `insert into violation_rules (id, tenant_id, entity, name, description, type, trigger, scope, scope_ids, schedule,
         severity, quota, quota_period, repeat_threshold, notify, status, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?::jsonb, ?::jsonb, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (id) do update set entity = excluded.entity, name = excluded.name, description = excluded.description,
         type = excluded.type, trigger = excluded.trigger, scope = excluded.scope, scope_ids = excluded.scope_ids,
         schedule = excluded.schedule, severity = excluded.severity, quota = excluded.quota,
         quota_period = excluded.quota_period, repeat_threshold = excluded.repeat_threshold, notify = excluded.notify,
         status = excluded.status, updated_at = excluded.updated_at`,
      [
        r.id, r.tenantId, r.entity, r.name, r.description, r.type, JSON.stringify(r.trigger), r.scope,
        JSON.stringify(r.scopeIds), JSON.stringify(r.schedule), r.severity, r.quota, r.quotaPeriod,
        r.repeatThreshold, r.notify, r.status, r.createdAt, r.updatedAt,
      ],
    );
  }

  async deleteRule(tenantId: string, id: string): Promise<void> {
    await this.query(`delete from violation_rules where tenant_id = ? and id = ?`, [tenantId, id]);
  }

  async listActiveRules(tenantId: string): Promise<ViolationRule[]> {
    const rows = await this.query(`select * from violation_rules where tenant_id = ? and status = 'active'`, [tenantId]);
    return rows.map(toRule);
  }

  async insertViolation(v: Violation, dedupeKey: string): Promise<boolean> {
    const rows = await this.query(
      `insert into violations (id, tenant_id, rule_id, rule_name, entity, type, driver_id, vehicle_id, recorded_value,
         threshold, severity, latitude, longitude, occurred_at, status, dedupe_key, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict (tenant_id, rule_id, dedupe_key) do nothing
       returning id`,
      [
        v.id, v.tenantId, v.ruleId, v.ruleName, v.entity, v.type, v.driverId, v.vehicleId, v.recordedValue,
        v.threshold, v.severity, v.latitude, v.longitude, v.occurredAt, v.status, dedupeKey, v.createdAt,
      ],
    );
    return rows.length > 0;
  }

  async subjectTotals(tenantId: string, scope: ViolationScope, subject: SubjectColumn): Promise<SubjectTotals[]> {
    const where = scopeSql(tenantId, scope);
    const rows = await this.query(
      `with t as (
         select v.${subject} as subject_id, count(*)::int as total,
           count(*) filter (where v.severity = 'low')::int as low,
           count(*) filter (where v.severity = 'medium')::int as medium,
           count(*) filter (where v.severity = 'high')::int as high,
           count(*) filter (where v.severity = 'critical')::int as critical,
           count(distinct v.vehicle_id)::int as vehicles_involved,
           mode() within group (order by v.type) as most_frequent,
           max(v.occurred_at) as last_at,
           (array_agg(v.rule_id order by v.occurred_at desc, v.id))[1] as last_rule_id
         from violations v where ${where.sql} group by v.${subject}
       )
       select t.*, ${subject === "driver_id" ? "d.name" : "nullif(trim(concat_ws(' ', fv.make, fv.model)), '')"} as name,
         ${subject === "driver_id" ? "null" : "coalesce(nullif(fv.plate_number, ''), fv.registration_number)"} as plate
       from t
       ${subject === "driver_id"
         ? "left join fleet_drivers d on d.id = t.subject_id and d.tenant_id = ?"
         : "left join fleet_vehicles fv on fv.id = t.subject_id and fv.tenant_id = ?"}
       order by t.total desc, t.last_at desc`,
      [...where.params, tenantId],
    );
    return rows.map((row) => ({
      subjectId: row.subject_id == null ? null : String(row.subject_id),
      total: Number(row.total),
      bySeverity: { low: Number(row.low), medium: Number(row.medium), high: Number(row.high), critical: Number(row.critical) },
      mostFrequent: row.most_frequent as ViolationType,
      lastAt: new Date(row.last_at as string),
      lastRuleId: String(row.last_rule_id),
      name: row.name == null ? null : String(row.name),
      plate: row.plate == null ? null : String(row.plate),
      vehiclesInvolved: Number(row.vehicles_involved),
    }));
  }

  async ruleUse(tenantId: string, scope: ViolationScope, subject: SubjectColumn, starts: Date[]): Promise<RuleUse[]> {
    if (starts.length === 0) return [];
    const earliest = new Date(Math.min(...starts.map((d) => d.getTime())));
    const where = scopeSql(tenantId, { ...scope, from: earliest, to: undefined });
    const rows = await this.query(
      `select v.${subject} as subject_id, v.rule_id, ${starts.map((_, i) => `count(*) filter (where v.occurred_at >= ?)::int as c${i}`).join(", ")}
       from violations v where ${where.sql} and v.${subject} is not null group by v.${subject}, v.rule_id`,
      [...starts, ...where.params],
    );
    return rows.map((row) => ({ subjectId: String(row.subject_id), ruleId: String(row.rule_id), counts: starts.map((_, i) => Number(row[`c${i}`])) }));
  }

  async pageViolations(tenantId: string, q: ViolationPageQuery): Promise<{ items: ViolationListRow[]; total: number }> {
    const where = scopeSql(tenantId, q);
    const clauses = [where.sql];
    const params = [...where.params];
    if (q.severity) {
      clauses.push("v.severity = ?");
      params.push(q.severity);
    }
    if (q.type) {
      clauses.push("v.type = ?");
      params.push(q.type);
    }
    const search = q.search?.trim();
    if (search) {
      const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      clauses.push("(v.id ilike ? or v.rule_name ilike ? or d.name ilike ? or fv.plate_number ilike ? or fv.registration_number ilike ?)");
      params.push(like, like, like, like, like);
    }
    const from = `from violations v
      left join fleet_drivers d on d.id = v.driver_id and d.tenant_id = v.tenant_id
      left join fleet_vehicles fv on fv.id = v.vehicle_id and fv.tenant_id = v.tenant_id
      where ${clauses.join(" and ")}`;
    const [rows, [count]] = await Promise.all([
      this.query(
        `select v.*, d.name as driver_name, coalesce(nullif(fv.plate_number, ''), fv.registration_number) as vehicle_plate,
           nullif(trim(concat_ws(' ', fv.make, fv.model)), '') as vehicle_name
         ${from} order by v.occurred_at desc, v.id limit ? offset ?`,
        [...params, q.limit, q.offset],
      ),
      this.query(`select count(*)::int as n ${from}`, params),
    ]);
    return {
      items: rows.map((row) => ({
        ...toViolation(row),
        driverName: row.driver_name == null ? null : String(row.driver_name),
        vehiclePlate: row.vehicle_plate == null ? null : String(row.vehicle_plate),
        vehicleName: row.vehicle_name == null ? null : String(row.vehicle_name),
      })),
      total: Number(count?.n ?? 0),
    };
  }

  async findViolation(tenantId: string, id: string): Promise<Violation | null> {
    const [row] = await this.query(`select * from violations where tenant_id = ? and id = ?`, [tenantId, id]);
    return row ? toViolation(row) : null;
  }

  async countViolationsByRule(tenantId: string, since: Date, owned?: OwnedSubjects): Promise<Map<string, number>> {
    if (owned && owned.vehicleIds.length === 0 && owned.driverIds.length === 0) return new Map();
    const subjects = owned ? ownedSubjectsSql(owned) : { sql: "", params: [] };
    const rows = await this.query(
      `select rule_id, count(*)::int as n from violations where tenant_id = ? and occurred_at >= ?${subjects.sql} group by rule_id`,
      [tenantId, since, ...subjects.params],
    );
    return new Map(rows.map((row) => [String(row.rule_id), Number(row.n)]));
  }

  async setViolationStatus(tenantId: string, id: string, status: ViolationStatus): Promise<Violation | null> {
    const [row] = await this.query(
      `update violations set status = ? where tenant_id = ? and id = ? returning *`,
      [status, tenantId, id],
    );
    return row ? toViolation(row) : null;
  }

  async startStreak(tenantId: string, ruleId: string, vehicleId: string, at: Date): Promise<Date> {
    const [row] = await this.query(
      `insert into violation_streaks (tenant_id, rule_id, vehicle_id, started_at) values (?, ?, ?, ?)
       on conflict (tenant_id, rule_id, vehicle_id) do update set started_at = violation_streaks.started_at
       returning started_at`,
      [tenantId, ruleId, vehicleId, at],
    );
    return new Date(row.started_at as string);
  }

  async endStreaks(tenantId: string, vehicleId: string, ruleIds: string[]): Promise<void> {
    if (ruleIds.length === 0) return;
    await this.query(
      `delete from violation_streaks where tenant_id = ? and vehicle_id = ? and rule_id in (${ruleIds.map(() => "?").join(", ")})`,
      [tenantId, vehicleId, ...ruleIds],
    );
  }

  async dailyCounts(tenantId: string, from: Date, to: Date, timeZone: string): Promise<ViolationDayCount[]> {
    const rows = await this.query(
      `select vehicle_id, driver_id, to_char((occurred_at at time zone ?)::date, 'YYYY-MM-DD') as day, type, count(*)::int as count
       from violations where tenant_id = ? and occurred_at >= ? and occurred_at < ?
       group by vehicle_id, driver_id, day, type`,
      [timeZone, tenantId, from, to],
    );
    return rows.map((r) => ({
      vehicleId: (r.vehicle_id as string | null) ?? null,
      driverId: (r.driver_id as string | null) ?? null,
      day: r.day as string,
      type: r.type as ViolationType,
      count: Number(r.count),
    }));
  }

  private async query(sql: string, params: unknown[]): Promise<Row[]> {
    const orm = await getFleetOrm(this.config.db);
    return orm.em.fork().getConnection().execute<Row[]>(sql, params);
  }
}

/** For the in-memory backend and tests. */
@Injectable()
export class InMemoryViolationsRepository implements ViolationsRepository {
  readonly rules = new Map<string, ViolationRule>();
  readonly violations: Array<Violation & { dedupeKey: string }> = [];
  private readonly streaks = new Map<string, Date>();

  async listRules(tenantId: string, entity?: RuleEntity) {
    return [...this.rules.values()]
      .filter((r) => r.tenantId === tenantId && (!entity || r.entity === entity))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async findRule(tenantId: string, id: string) {
    const rule = this.rules.get(id);
    return rule && rule.tenantId === tenantId ? { ...rule } : null;
  }

  async saveRule(rule: ViolationRule) {
    this.rules.set(rule.id, { ...rule });
  }

  async deleteRule(tenantId: string, id: string) {
    if (this.rules.get(id)?.tenantId === tenantId) this.rules.delete(id);
  }

  async listActiveRules(tenantId: string) {
    return [...this.rules.values()].filter((r) => r.tenantId === tenantId && r.status === "active");
  }

  async insertViolation(v: Violation, dedupeKey: string) {
    if (this.violations.some((x) => x.tenantId === v.tenantId && x.ruleId === v.ruleId && x.dedupeKey === dedupeKey)) return false;
    this.violations.push({ ...v, dedupeKey });
    return true;
  }

  async subjectTotals(tenantId: string, scope: ViolationScope, subject: SubjectColumn): Promise<SubjectTotals[]> {
    const groups = new Map<string | null, Violation[]>();
    for (const v of this.newest(tenantId, scope)) {
      const key = subject === "driver_id" ? v.driverId : v.vehicleId;
      groups.set(key, [...(groups.get(key) ?? []), v]);
    }
    return [...groups].map(([subjectId, list]) => {
      const types = new Map<ViolationType, number>();
      for (const v of list) types.set(v.type, (types.get(v.type) ?? 0) + 1);
      const bySeverity = { low: 0, medium: 0, high: 0, critical: 0 };
      for (const v of list) bySeverity[v.severity] += 1;
      return {
        subjectId,
        total: list.length,
        bySeverity,
        mostFrequent: [...types].sort((a, b) => b[1] - a[1])[0][0],
        lastAt: list[0].occurredAt,
        lastRuleId: list[0].ruleId,
        name: null,
        plate: null,
        vehiclesInvolved: new Set(list.map((v) => v.vehicleId).filter(Boolean)).size,
      };
    }).sort((a, b) => b.total - a.total);
  }

  async ruleUse(tenantId: string, scope: ViolationScope, subject: SubjectColumn, starts: Date[]): Promise<RuleUse[]> {
    const use = new Map<string, RuleUse>();
    for (const v of this.newest(tenantId, { ...scope, from: undefined, to: undefined })) {
      const subjectId = subject === "driver_id" ? v.driverId : v.vehicleId;
      if (!subjectId) continue;
      const key = `${subjectId}:${v.ruleId}`;
      const entry = use.get(key) ?? { subjectId, ruleId: v.ruleId, counts: starts.map(() => 0) };
      starts.forEach((start, i) => {
        if (v.occurredAt >= start) entry.counts[i] += 1;
      });
      use.set(key, entry);
    }
    return [...use.values()];
  }

  async pageViolations(tenantId: string, q: ViolationPageQuery): Promise<{ items: ViolationListRow[]; total: number }> {
    const search = q.search?.trim().toLowerCase();
    const matches = this.newest(tenantId, q).filter(
      (v) => (!q.severity || v.severity === q.severity) && (!q.type || v.type === q.type) && (!search || [v.id, v.ruleName].some((f) => f.toLowerCase().includes(search))),
    );
    return {
      items: matches.slice(q.offset, q.offset + q.limit).map((v) => ({ ...v, driverName: null, vehiclePlate: null, vehicleName: null })),
      total: matches.length,
    };
  }

  private newest(tenantId: string, scope: ViolationScope): Violation[] {
    return this.violations.filter((v) => inScope(v, tenantId, scope)).sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  }

  async findViolation(tenantId: string, id: string) {
    return this.violations.find((v) => v.tenantId === tenantId && v.id === id) ?? null;
  }

  async countViolationsByRule(tenantId: string, since: Date, owned?: OwnedSubjects) {
    const counts = new Map<string, number>();
    for (const v of this.violations) {
      if (owned && !((v.vehicleId && owned.vehicleIds.includes(v.vehicleId)) || (v.driverId && owned.driverIds.includes(v.driverId)))) continue;
      if (v.tenantId === tenantId && v.occurredAt >= since) counts.set(v.ruleId, (counts.get(v.ruleId) ?? 0) + 1);
    }
    return counts;
  }

  async setViolationStatus(tenantId: string, id: string, status: ViolationStatus) {
    const v = this.violations.find((x) => x.tenantId === tenantId && x.id === id);
    if (!v) return null;
    v.status = status;
    return v;
  }

  async dailyCounts(tenantId: string, from: Date, to: Date, timeZone: string): Promise<ViolationDayCount[]> {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const counts = new Map<string, ViolationDayCount>();
    for (const v of this.violations) {
      if (v.tenantId !== tenantId || v.occurredAt < from || v.occurredAt >= to) continue;
      const entry = { vehicleId: v.vehicleId, driverId: v.driverId, day: day.format(v.occurredAt), type: v.type };
      const key = JSON.stringify(entry);
      const found = counts.get(key);
      if (found) found.count += 1;
      else counts.set(key, { ...entry, count: 1 });
    }
    return [...counts.values()];
  }

  async startStreak(tenantId: string, ruleId: string, vehicleId: string, at: Date) {
    const key = `${tenantId}:${ruleId}:${vehicleId}`;
    if (!this.streaks.has(key)) this.streaks.set(key, at);
    return this.streaks.get(key)!;
  }

  async endStreaks(tenantId: string, vehicleId: string, ruleIds: string[]) {
    for (const ruleId of ruleIds) this.streaks.delete(`${tenantId}:${ruleId}:${vehicleId}`);
  }
}
