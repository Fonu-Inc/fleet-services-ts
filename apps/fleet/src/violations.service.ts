import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { DriverBehaviorUseCase } from "./contexts/fleet/drivers/application/use-cases/driver-behavior.use-case";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import {
  DRIVING_SPEED_KPH,
  deviceReportsOverspeed,
  harshForces,
  harshTypesFromAlarm,
  inWindow,
  lagosClock,
  normaliseRuleInput,
  QUOTA_PERIODS,
  quotaPeriodStart,
  ruleApplies,
  ruleIsLive,
  thresholdLabel,
  windowDate,
  type CorneringDetection,
  type HarshType,
  type Kinematics,
  type RuleEntity,
  type Violation,
  type ViolationRule,
  type ViolationRuleInput,
  type ViolationSeverity,
  type ViolationStatus,
  type ViolationType,
} from "./violations.domain";
import { regionForPosition, UNKNOWN_REGION } from "./contexts/fleet/reports/domain/region-from-position";
import {
  VIOLATIONS_REPOSITORY,
  type SubjectColumn,
  type ViolationListRow,
  type ViolationScope,
  type ViolationsRepository,
} from "./violations.repository";
import { ViolationAlertMailer } from "./violation-alert.mailer";
import { SPEEDING_ALERT_TYPES, SPEEDING_TRIP_GATE, speedingAlertNotifies, type SpeedingTripGate } from "./speeding-trip-gate";
import { errorMessage, orFallback } from "@shared/errors";

export class ViolationRuleNotFoundError extends Error {
  constructor() {
    super("Violation rule not found");
  }
}

export class ViolationNotFoundError extends Error {
  constructor() {
    super("Violation not found");
  }
}

// shortcut: rules and vehicle drivers are cached per pod for 30s, so a rule edit on another pod takes up to 30s to apply here. Move to a bus-invalidated cache if that matters.
const CACHE_MS = 30_000;

type Fix = {
  tenantId: string;
  vehicleId: string;
  speedKph: number | null;
  heading?: number | null;
  latitude: number | null;
  longitude: number | null;
  at: Date;
  alarm?: unknown;
};

type HarshEvent = {
  tenantId: string;
  type: ViolationType;
  vehicleId: string | null;
  driverId: string | null;
  latitude: number | null;
  longitude: number | null;
  at: Date;
  /** Identifies the source event so a redelivery raises nothing new. */
  sourceKey: string;
};

export type Owned = { vehicles: Set<string>; drivers: Set<string> } | null;

export type ViolationSummaryQuery = {
  entity?: RuleEntity;
  from?: Date;
  to?: Date;
  vehicleId?: string;
  driverId?: string;
  /** Narrow the items page only; the totals and subjects cover every severity. */
  severity?: ViolationSeverity;
  type?: ViolationType;
  search?: string;
  page: number;
  limit: number;
};

export function toRuleView(rule: ViolationRule, violationCount = 0) {
  return {
    id: rule.id,
    entity: rule.entity,
    name: rule.name,
    description: rule.description,
    type: rule.type,
    trigger: rule.trigger,
    threshold: thresholdLabel(rule),
    scope: rule.scope,
    scopeIds: rule.scopeIds,
    schedule: rule.schedule,
    severity: rule.severity,
    quota: rule.quota,
    quotaPeriod: rule.quotaPeriod,
    repeatThreshold: rule.repeatThreshold,
    notify: rule.notify,
    status: rule.status,
    violationCount,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

export function toViolationView(v: Violation) {
  return {
    id: v.id,
    ruleId: v.ruleId,
    ruleName: v.ruleName,
    entity: v.entity,
    type: v.type,
    driverId: v.driverId,
    vehicleId: v.vehicleId,
    recordedValue: v.recordedValue,
    threshold: v.threshold,
    severity: v.severity,
    latitude: v.latitude,
    longitude: v.longitude,
    occurredAt: v.occurredAt.toISOString(),
    status: v.status,
  };
}

export function toViolationListView(v: ViolationListRow) {
  const region = regionForPosition(v.latitude, v.longitude);
  return {
    ...toViolationView(v),
    driverName: v.driverName,
    vehiclePlate: v.vehiclePlate,
    vehicleName: v.vehicleName,
    placeName: region === UNKNOWN_REGION ? null : region,
  };
}

/**
 * Violation rules and the engine that applies them (TD-23). GPS speed drives
 * overspeeding and restricted-hours rules; harsh-driving rules fire only on
 * events a tracker reports or the API records, so they depend on the hardware.
 */
@Injectable()
export class ViolationsService {
  private readonly logger = new Logger(ViolationsService.name);
  private readonly rulesCache = new Map<string, { rules: ViolationRule[]; at: number }>();
  private readonly driverCache = new Map<string, { driverId: string | null; ownerId: string | null; at: number }>();
  // shortcut: the previous fix is pod-local, so with several fleet pods a pair split across pods measures no g-force. Move to Redis if harsh events go missing.
  private readonly lastFix = new Map<string, Kinematics>();

  constructor(
    @Inject(VIOLATIONS_REPOSITORY) private readonly repo: ViolationsRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(DriverBehaviorUseCase) private readonly behavior: DriverBehaviorUseCase,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Optional() @Inject(ViolationAlertMailer) private readonly mailer?: ViolationAlertMailer,
    @Optional() @Inject(AppConfigService) private readonly config?: Pick<AppConfigService, "valhallaCorneringEnabled">,
    @Optional() @Inject(SPEEDING_TRIP_GATE) private readonly speedingTrips?: SpeedingTripGate,
  ) {}

  async listRules(tenantId: string, entity?: RuleEntity, owned: Owned = null) {
    const subjects = owned ? { vehicleIds: [...owned.vehicles], driverIds: [...owned.drivers] } : undefined;
    const [rules, counts] = await Promise.all([
      this.repo.listRules(tenantId, entity),
      this.repo.countViolationsByRule(tenantId, new Date(0), subjects),
    ]);
    return rules.map((rule) => toRuleView(rule, counts.get(rule.id) ?? 0));
  }

  async createRule(tenantId: string, input: ViolationRuleInput, now = new Date()) {
    const rule: ViolationRule = { id: randomUUID(), tenantId, ...normaliseRuleInput(input), createdAt: now, updatedAt: now };
    await this.repo.saveRule(rule);
    this.rulesCache.delete(tenantId);
    return toRuleView(rule);
  }

  async updateRule(tenantId: string, id: string, input: ViolationRuleInput, now = new Date()) {
    const existing = await this.repo.findRule(tenantId, id);
    if (!existing) throw new ViolationRuleNotFoundError();
    const rule: ViolationRule = { ...existing, ...normaliseRuleInput(input, existing), updatedAt: now };
    await this.repo.saveRule(rule);
    this.rulesCache.delete(tenantId);
    return toRuleView(rule);
  }

  async deleteRule(tenantId: string, id: string) {
    if (!(await this.repo.findRule(tenantId, id))) throw new ViolationRuleNotFoundError();
    await this.repo.deleteRule(tenantId, id);
    this.rulesCache.delete(tenantId);
  }

  async setStatus(tenantId: string, id: string, status: ViolationStatus, owned: Owned) {
    const existing = await this.repo.findViolation(tenantId, id);
    if (!existing || !visible(existing, owned)) throw new ViolationNotFoundError();
    const updated = await this.repo.setViolationStatus(tenantId, id, status);
    if (!updated) throw new ViolationNotFoundError();
    return toViolationView(updated);
  }

  /**
   * What the Violations pages show: per driver (or vehicle) the totals, quota
   * use and whether they are a repeat offender, over the whole window, and one
   * page of the violations themselves.
   */
  async summary(tenantId: string, query: ViolationSummaryQuery, owned: Owned, now = new Date()) {
    const scope: ViolationScope = {
      entity: query.entity,
      from: query.from,
      to: query.to,
      vehicleId: query.vehicleId,
      driverId: query.driverId,
      owned: owned ? { vehicleIds: [...owned.vehicles], driverIds: [...owned.drivers] } : undefined,
    };
    const subject: SubjectColumn = query.entity === "drivers" || (!query.entity && query.driverId && !query.vehicleId) ? "driver_id" : "vehicle_id";
    const starts = QUOTA_PERIODS.map((period) => quotaPeriodStart(period, now));
    const [totals, use, rules, page] = await Promise.all([
      this.repo.subjectTotals(tenantId, scope, subject),
      this.repo.ruleUse(tenantId, scope, subject, starts),
      this.repo.listRules(tenantId, query.entity),
      this.repo.pageViolations(tenantId, { ...scope, severity: query.severity, type: query.type, search: query.search, offset: (query.page - 1) * query.limit, limit: query.limit }),
    ]);
    const ruleById = new Map(rules.map((r) => [r.id, r]));
    // Uses of a rule in its own quota period (day, week or month), per subject.
    const usedInQuota = new Map<string, Map<string, number>>();
    for (const u of use) {
      const rule = ruleById.get(u.ruleId);
      if (!rule) continue;
      const bySubject = usedInQuota.get(u.subjectId) ?? new Map<string, number>();
      bySubject.set(u.ruleId, u.counts[QUOTA_PERIODS.indexOf(rule.quotaPeriod)]);
      usedInQuota.set(u.subjectId, bySubject);
    }

    const subjects = totals.flatMap((t) => {
      if (t.subjectId === null) return [];
      const used = usedInQuota.get(t.subjectId) ?? new Map<string, number>();
      // A subject repeats when any rule's count in its own quota period reaches the rule's repeat threshold.
      const repeatOffender = [...used].some(([ruleId, n]) => n >= ruleById.get(ruleId)!.repeatThreshold);
      const latestRule = ruleById.get(t.lastRuleId);
      const quotaUsed = latestRule ? (used.get(latestRule.id) ?? 0) : 0;
      return [{
        subjectId: t.subjectId,
        name: t.name,
        plate: t.plate,
        total: t.total,
        critical: t.bySeverity.critical,
        bySeverity: t.bySeverity,
        vehiclesInvolved: t.vehiclesInvolved,
        mostFrequent: t.mostFrequent,
        lastAt: t.lastAt.toISOString(),
        quota: latestRule
          ? { ruleId: latestRule.id, ruleName: latestRule.name, used: quotaUsed, quota: latestRule.quota, period: latestRule.quotaPeriod, exceeded: quotaUsed > latestRule.quota }
          : null,
        repeatOffender,
      }];
    });

    return {
      total: totals.reduce((n, t) => n + t.total, 0),
      criticalCount: totals.reduce((n, t) => n + t.bySeverity.critical, 0),
      bySeverity: totals.reduce(
        (acc, t) => ({ low: acc.low + t.bySeverity.low, medium: acc.medium + t.bySeverity.medium, high: acc.high + t.bySeverity.high, critical: acc.critical + t.bySeverity.critical }),
        { low: 0, medium: 0, high: 0, critical: 0 },
      ),
      subjectsWithViolations: subjects.length,
      repeatOffenders: subjects.filter((s) => s.repeatOffender).length,
      subjects,
      items: page.items.map(toViolationListView),
      itemsMeta: { total: page.total, page: query.page, limit: query.limit, totalPages: Math.ceil(page.total / query.limit) },
    };
  }

  /** One GPS fix: speeding and restricted-hours rules, plus any harsh-driving alarm the tracker sent. */
  async onFix(fix: Fix): Promise<void> {
    // No early return without rules: device alarms still feed the driver score.
    const rules = await this.activeRules(fix.tenantId);
    const driverId = await this.driverOf(fix.tenantId, fix.vehicleId);
    const subject = { vehicleId: fix.vehicleId, driverId };
    const behaviourDriverId = await this.behaviourDriverOf(fix.tenantId, fix.vehicleId);

    const speeding = rules.filter((r) => r.type === "overspeeding");
    const ended: string[] = [];
    for (const rule of speeding) {
      const over = fix.speedKph !== null && fix.speedKph > (rule.trigger.speedKph ?? Infinity);
      if (!over || !ruleIsLive(rule, fix.at) || !ruleApplies(rule, subject)) {
        ended.push(rule.id);
        continue;
      }
      const started = await this.repo.startStreak(fix.tenantId, rule.id, fix.vehicleId, fix.at);
      if (fix.at.getTime() - started.getTime() >= (rule.trigger.minDurationSeconds ?? 0) * 1000) {
        const raised = await this.raise(rule, subject, `${Math.round(fix.speedKph!)} km/h`, fix, `streak:${fix.vehicleId}:${started.toISOString()}`);
        if (raised) await this.recordBehavior(fix, behaviourDriverId, "overspeeding");
      }
    }
    await this.repo.endStreaks(fix.tenantId, fix.vehicleId, ended);

    if (fix.speedKph !== null && fix.speedKph >= DRIVING_SPEED_KPH) {
      for (const rule of rules.filter((r) => r.type === "restricted_hours")) {
        const t = rule.trigger;
        if (!ruleIsLive(rule, fix.at) || !ruleApplies(rule, subject)) continue;
        if (!inWindow(fix.at, t.restrictedStart!, t.restrictedEnd!, t.restrictedDays ?? [])) continue;
        const { minutes } = lagosClock(fix.at);
        const local = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
        // One violation per restricted window, so a night that crosses midnight counts once.
        await this.raise(rule, subject, `Driving at ${local}`, fix, `day:${fix.vehicleId}:${windowDate(fix.at, t.restrictedStart!, t.restrictedEnd!)}`);
      }
    }

    if (deviceReportsOverspeed(fix.alarm)) await this.recordBehavior(fix, behaviourDriverId, "overspeeding");

    const alarmed = harshTypesFromAlarm(fix.alarm);
    await this.measureHarsh(fix, rules, subject, behaviourDriverId, alarmed);

    for (const type of alarmed) {
      const recorded = await this.recordBehavior(fix, behaviourDriverId, type);
      const sourceKey = recorded ? `event:${recorded.id}` : `alarm:${fix.vehicleId}:${fix.at.toISOString()}:${type}`;
      await this.onHarshEvent({ tenantId: fix.tenantId, type, vehicleId: fix.vehicleId, driverId, latitude: fix.latitude, longitude: fix.longitude, at: fix.at, sourceKey });
    }
  }

  /** Harsh-driving rules with a g threshold, against the force between this fix and the vehicle's last one. */
  private async measureHarsh(
    fix: Fix,
    rules: ViolationRule[],
    subject: { vehicleId: string | null; driverId: string | null },
    behaviourDriverId: string | null,
    alarmed: HarshType[],
  ) {
    const key = `${fix.tenantId}:${fix.vehicleId}`;
    const prev = this.lastFix.get(key);
    const next: Kinematics = { speedKph: fix.speedKph, heading: fix.heading ?? null, at: fix.at };
    if (!prev || fix.at > prev.at) this.lastFix.set(key, next);
    if (!prev) return;
    const forces = harshForces(prev, next);
    for (const [type, g] of Object.entries(forces) as Array<[HarshType, number]>) {
      // The device's own alarm already raises this type for this fix.
      if (alarmed.includes(type)) continue;
      // Speed times turn rate cannot tell a bend from a junction; tracking measures cornering on the road instead.
      if (type === "harsh_cornering" && this.config?.valhallaCorneringEnabled) continue;
      let raised = false;
      for (const rule of rules) {
        if (rule.type !== type || rule.trigger.thresholdG === undefined || g < rule.trigger.thresholdG) continue;
        if (!ruleIsLive(rule, fix.at) || !ruleApplies(rule, subject)) continue;
        raised = (await this.raise(rule, subject, `${g.toFixed(2)} g`, fix, `measured:${fix.vehicleId}:${fix.at.toISOString()}:${type}`)) || raised;
      }
      if (raised) await this.recordBehavior(fix, behaviourDriverId, type);
    }
  }

  /** Recorded for the vehicle even with no known driver, so vehicle insights count it. */
  private async recordBehavior(fix: Fix, driverId: string | null, type: "overspeeding" | HarshType) {
    if (!fix.vehicleId) return null;
    return this.behavior.recordEvent(fix.tenantId, {
      driverId,
      vehicleId: fix.vehicleId,
      type,
      severity: "medium",
      speedKph: fix.speedKph,
      latitude: fix.latitude,
      longitude: fix.longitude,
      occurredAt: fix.at.toISOString(),
    });
  }

  /**
   * A harsh turn tracking measured from the matched road. Tracking only sends turns past its own
   * floor, so it always counts towards the driver score; rules with a g threshold also need that.
   */
  async onCorneringDetected(detection: CorneringDetection): Promise<void> {
    if (!this.config?.valhallaCorneringEnabled) return;
    const rules = (await this.activeRules(detection.tenantId)).filter((r) => r.type === "harsh_cornering");
    const driverId = await this.driverOf(detection.tenantId, detection.vehicleId);
    const subject = { vehicleId: detection.vehicleId, driverId };
    const sourceKey = `cornering:${detection.vehicleId}:${detection.at.toISOString()}`;
    for (const rule of rules) {
      if (rule.trigger.thresholdG !== undefined && detection.lateralG < rule.trigger.thresholdG) continue;
      if (!ruleIsLive(rule, detection.at) || !ruleApplies(rule, subject)) continue;
      await this.raise(rule, subject, `${detection.lateralG.toFixed(2)} g`, detection, sourceKey);
    }
    await this.recordBehavior(detection, await this.behaviourDriverOf(detection.tenantId, detection.vehicleId), "harsh_cornering");
  }

  /** A harsh-driving behaviour event, from a tracker alarm or recorded through the API. */
  async onHarshEvent(event: HarshEvent): Promise<void> {
    if (!event.type.startsWith("harsh_")) return;
    const rules = (await this.activeRules(event.tenantId)).filter((r) => r.type === event.type);
    const subject = { vehicleId: event.vehicleId, driverId: event.driverId };
    for (const rule of rules) {
      if (!ruleIsLive(rule, event.at) || !ruleApplies(rule, subject)) continue;
      await this.raise(rule, subject, "Reported by device", event, event.sourceKey);
    }
  }

  private async raise(
    rule: ViolationRule,
    subject: { vehicleId: string | null; driverId: string | null },
    recordedValue: string,
    where: { latitude: number | null; longitude: number | null; at: Date },
    dedupeKey: string,
  ): Promise<boolean> {
    const violation: Violation = {
      id: randomUUID(),
      tenantId: rule.tenantId,
      ruleId: rule.id,
      ruleName: rule.name,
      entity: rule.entity,
      type: rule.type,
      driverId: subject.driverId,
      vehicleId: subject.vehicleId,
      recordedValue,
      threshold: thresholdLabel(rule),
      severity: rule.severity,
      latitude: where.latitude,
      longitude: where.longitude,
      occurredAt: where.at,
      status: "open",
      createdAt: new Date(),
    };
    if (!(await this.repo.insertViolation(violation, dedupeKey))) return false;
    if (!rule.notify) return true;
    const alertId = randomUUID();
    if (SPEEDING_ALERT_TYPES.has(rule.type)
      && !(await speedingAlertNotifies(this.speedingTrips, this.logger, { tenantId: rule.tenantId, vehicleId: subject.vehicleId, alertId }))) return true;
    await this.mailer?.send(rule, violation);
    await orFallback(async () => {
      await this.bus.publish(`tm.${rule.tenantId}.alert.triggered`, {
        id: alertId,
        type: "alert.triggered",
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: rule.tenantId,
        data: {
          alert_type: "violation",
          severity: rule.severity,
          ...(subject.vehicleId ? { vehicle_id: subject.vehicleId } : {}),
          ...(subject.driverId ? { driver_id: subject.driverId } : {}),
          violation_id: violation.id,
          violation_type: rule.type,
          rule_name: rule.name,
          recorded_value: recordedValue,
          threshold: violation.threshold,
        },
      });
    }, undefined, (error) => this.logger.warn(`violation_alert_failed:${violation.id}:${errorMessage(error)}`));
    return true;
  }

  private async activeRules(tenantId: string): Promise<ViolationRule[]> {
    const hit = this.rulesCache.get(tenantId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.rules;
    const rules = await this.repo.listActiveRules(tenantId);
    this.rulesCache.set(tenantId, { rules, at: Date.now() });
    return rules;
  }

  private async driverOf(tenantId: string, vehicleId: string): Promise<string | null> {
    const key = `${tenantId}:${vehicleId}`;
    const hit = this.driverCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.driverId;
    const vehicle = await this.vehicles.findById(vehicleId, tenantId);
    const driverId = vehicle?.assignedDriverId ?? null;
    this.driverCache.set(key, { driverId, ownerId: vehicle?.ownerOperatorId ?? null, at: Date.now() });
    return driverId;
  }

  /** Who a behaviour event belongs to: the assigned driver, else the owner operator who drives their own vehicle. */
  private async behaviourDriverOf(tenantId: string, vehicleId: string): Promise<string | null> {
    const driverId = await this.driverOf(tenantId, vehicleId);
    return driverId ?? this.driverCache.get(`${tenantId}:${vehicleId}`)?.ownerId ?? null;
  }
}

function visible(v: Violation, owned: Owned): boolean {
  if (!owned) return true;
  return (v.vehicleId !== null && owned.vehicles.has(v.vehicleId)) || (v.driverId !== null && owned.drivers.has(v.driverId));
}
