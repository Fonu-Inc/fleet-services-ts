import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  BEHAVIOR_EVENT_REPOSITORY,
  BEHAVIOR_EVENT_TYPES,
  type BehaviorEventRepository,
  type BehaviorEventType,
  type StoredBehaviorEvent,
} from "../../drivers/domain/driver-behavior";
import { DRIVER_REPOSITORY, type DriverRepository } from "../../drivers/domain/repositories/driver.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../vehicles/domain/repositories/vehicle.repository";
import { type DailyDriving, type DailyDrivingRows, HttpDailyDrivingReader } from "../infrastructure/http-daily-driving.reader";
import { SharedRead } from "../../../../utils/shared-read";
import { EnabledBehaviorTypes } from "../../../../behavior-event-gate";
import { VIOLATIONS_REPOSITORY, type ViolationDayCount, type ViolationsRepository } from "../../../../violations.repository";

export type InsightDay = {
  date: string;
  distanceKm: number;
  drivingMinutes: number;
  idleMinutes: number;
  trips: number;
  nightTrips: number;
  harshBraking: number;
  harshAcceleration: number;
  harshCornering: number;
  overspeeding: number;
};

export type InsightSubjectView = { id: string; name: string; history: InsightDay[] | null };

const EMPTY = (date: string): InsightDay => ({
  date, distanceKm: 0, drivingMinutes: 0, idleMinutes: 0, trips: 0, nightTrips: 0,
  harshBraking: 0, harshAcceleration: 0, harshCornering: 0, overspeeding: 0,
});

const EVENT_FIELD: Partial<Record<StoredBehaviorEvent["type"], keyof InsightDay>> = {
  harsh_braking: "harshBraking",
  harsh_acceleration: "harshAcceleration",
  harsh_cornering: "harshCornering",
  overspeeding: "overspeeding",
};

function lagosDate(at: Date): string {
  return new Date(at.getTime() + 60 * 60 * 1000).toISOString().slice(0, 10);
}

const INSIGHTS_TIME_ZONE = "Africa/Lagos";

/**
 * Days with driving or events, oldest first; null when there is nothing at all.
 * A day counts the more of its behaviour events and its recorded violations of each type,
 * so a violation still costs points when no behaviour event was written for it.
 */
export function buildHistory(driving: DailyDriving[], events: StoredBehaviorEvent[], violations: ViolationDayCount[] = []): InsightDay[] | null {
  const days = new Map<string, InsightDay>();
  const day = (date: string) => days.get(date) ?? days.set(date, EMPTY(date)).get(date)!;
  for (const d of driving) {
    const target = day(d.date);
    target.distanceKm += d.distanceKm;
    target.drivingMinutes += d.drivingMinutes;
    target.idleMinutes += d.idleMinutes;
    target.trips += d.trips;
    target.nightTrips += d.nightTrips;
  }
  for (const event of events) {
    const field = EVENT_FIELD[event.type];
    if (field) (day(lagosDate(event.occurredAt))[field] as number) += 1;
  }
  const recorded = new Map<string, number>();
  for (const v of violations) {
    const field = EVENT_FIELD[v.type as StoredBehaviorEvent["type"]];
    if (!field) continue;
    const key = `${v.day}|${field}`;
    recorded.set(key, (recorded.get(key) ?? 0) + v.count);
  }
  for (const [key, count] of recorded) {
    const [date, field] = key.split("|") as [string, keyof InsightDay];
    const target = day(date);
    (target[field] as number) = Math.max(target[field] as number, count);
  }
  if (days.size === 0) return null;
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Driver and Vehicle Insights: daily driving from recorded positions plus the
 * harsh-driving and speeding events. A driver's driving is that of the vehicle
 * assigned to them now.
 */
// Insights move with recorded trips, not by the second: one tenant read serves every caller for a minute.
const SNAPSHOT_TTL_MS = 60_000;

type Snapshot = {
  vehicles: Awaited<ReturnType<VehicleRepository["findAll"]>>;
  drivers: Awaited<ReturnType<DriverRepository["findAll"]>>;
  driving: DailyDrivingRows;
  events: Awaited<ReturnType<BehaviorEventRepository["findAll"]>>;
  violations: ViolationDayCount[];
};

@Injectable()
export class InsightsHistoryUseCase {
  // A snapshot missing some driving is served but not kept, so one failed tracking read is retried on the next call.
  private readonly snapshots = new SharedRead<Snapshot>(SNAPSHOT_TTL_MS, undefined, (s) => !s.driving.incomplete);

  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly drivers: DriverRepository,
    @Inject(BEHAVIOR_EVENT_REPOSITORY) private readonly events: BehaviorEventRepository,
    @Inject(HttpDailyDrivingReader) private readonly driving: HttpDailyDrivingReader,
    @Inject(VIOLATIONS_REPOSITORY) private readonly violations: Pick<ViolationsRepository, "dailyCounts">,
    @Optional() @Inject(EnabledBehaviorTypes) private readonly enabled?: Pick<EnabledBehaviorTypes, "forTenant">,
  ) {}

  async forVehicles(tenantId: string, days: number, ownedVehicleIds: ReadonlySet<string> | null): Promise<InsightSubjectView[]> {
    return (await this.vehicleHistories(tenantId, days, ownedVehicleIds)).subjects;
  }

  /** As forVehicles, saying whether a tracking read failed and left driving out. */
  async vehicleHistories(tenantId: string, days: number, ownedVehicleIds: ReadonlySet<string> | null): Promise<{ subjects: InsightSubjectView[]; drivingIncomplete: boolean }> {
    const { vehicles, driving, events, violations } = await this.snapshot(tenantId, days);
    const shown = vehicles.filter((v) => !ownedVehicleIds || ownedVehicleIds.has(v.id));
    const drivingOf = groupBy(driving, (d) => d.vehicleId);
    const eventsOf = groupBy(events, (e) => e.vehicleId);
    const violationsOf = groupBy(violations, (v) => v.vehicleId);
    const subjects = shown.map((v) => ({
      id: v.id,
      name: v.plateNumber,
      history: buildHistory(drivingOf.get(v.id) ?? [], eventsOf.get(v.id) ?? [], violationsOf.get(v.id) ?? []),
    }));
    return { subjects, drivingIncomplete: driving.incomplete === true };
  }

  async forDrivers(
    tenantId: string,
    days: number,
    ownedDriverIds: ReadonlySet<string> | null,
    ownedVehicleIds: ReadonlySet<string> | null,
  ): Promise<InsightSubjectView[]> {
    const { vehicles, drivers, driving, events, violations } = await this.snapshot(tenantId, days);
    const shown = drivers.filter((d) => !ownedDriverIds || ownedDriverIds.has(d.id));
    const vehicleOf = new Map(vehicles
      .filter((v) => v.assignedDriverId && (!ownedVehicleIds || ownedVehicleIds.has(v.id)))
      .map((v) => [v.assignedDriverId!, v.id]));
    const drivingOf = groupBy(driving, (d) => d.vehicleId);
    const eventsOf = groupBy(events, (e) => e.driverId);
    const violationsOf = groupBy(violations, (v) => v.driverId);
    return shown.map((d) => {
      const vehicleId = vehicleOf.get(d.id);
      return {
        id: d.id,
        name: d.name,
        history: buildHistory(vehicleId ? drivingOf.get(vehicleId) ?? [] : [], eventsOf.get(d.id) ?? [], violationsOf.get(d.id) ?? []),
      };
    });
  }

  /** The behaviour types with an active violation rule: the habits Insights scores. Every type when no gate is wired. */
  async enabledBehaviorTypes(tenantId: string): Promise<BehaviorEventType[]> {
    const enabled = await this.enabled?.forTenant(tenantId);
    return BEHAVIOR_EVENT_TYPES.filter((type) => !enabled || enabled.has(type));
  }

  private snapshot(tenantId: string, days: number): Promise<Snapshot> {
    return this.snapshots.get(`${tenantId}:${days}`, async () => {
      const since = this.since(days);
      const [vehicles, drivers, events, counts, enabled] = await Promise.all([
        this.vehicles.findAll({ tenantId }),
        this.drivers.findAll({ tenantId }),
        this.events.findAll(tenantId, { since, limit: null }),
        this.violations.dailyCounts(tenantId, since, new Date(Date.now() + 60_000), INSIGHTS_TIME_ZONE),
        this.enabled?.forTenant(tenantId),
      ]);
      const violations = enabled ? counts.filter((v) => enabled.has(v.type as StoredBehaviorEvent["type"])) : counts;
      const driving = await this.driving.read(tenantId, vehicles.map((v) => v.id), days);
      return { vehicles, drivers, driving, events, violations };
    });
  }

  private since(days: number): Date {
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  }
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string | null | undefined): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (k == null) continue;
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}
