import { Inject, Injectable } from "@nestjs/common";
import {
  BEHAVIOR_EVENT_REPOSITORY,
  type BehaviorEventRepository,
  type StoredBehaviorEvent,
} from "../../drivers/domain/driver-behavior";
import { DRIVER_REPOSITORY, type DriverRepository } from "../../drivers/domain/repositories/driver.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../vehicles/domain/repositories/vehicle.repository";
import { type DailyDriving, HttpDailyDrivingReader } from "../infrastructure/http-daily-driving.reader";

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

/** Days with driving or events, oldest first; null when there is nothing at all. */
export function buildHistory(driving: DailyDriving[], events: StoredBehaviorEvent[]): InsightDay[] | null {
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
  if (days.size === 0) return null;
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Driver and Vehicle Insights: daily driving from recorded positions plus the
 * harsh-driving and speeding events. A driver's driving is that of the vehicle
 * assigned to them now.
 */
@Injectable()
export class InsightsHistoryUseCase {
  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly drivers: DriverRepository,
    @Inject(BEHAVIOR_EVENT_REPOSITORY) private readonly events: BehaviorEventRepository,
    @Inject(HttpDailyDrivingReader) private readonly driving: HttpDailyDrivingReader,
  ) {}

  async forVehicles(tenantId: string, days: number, ownedVehicleIds: ReadonlySet<string> | null): Promise<InsightSubjectView[]> {
    const vehicles = (await this.vehicles.findAll({ tenantId })).filter((v) => !ownedVehicleIds || ownedVehicleIds.has(v.id));
    const [driving, events] = await Promise.all([
      this.driving.read(tenantId, vehicles.map((v) => v.id), days),
      this.events.findAll(tenantId, { since: this.since(days), limit: null }),
    ]);
    return vehicles.map((v) => ({
      id: v.id,
      name: v.plateNumber,
      history: buildHistory(driving.filter((d) => d.vehicleId === v.id), events.filter((e) => e.vehicleId === v.id)),
    }));
  }

  async forDrivers(
    tenantId: string,
    days: number,
    ownedDriverIds: ReadonlySet<string> | null,
    ownedVehicleIds: ReadonlySet<string> | null,
  ): Promise<InsightSubjectView[]> {
    const [drivers, vehicles] = await Promise.all([
      this.drivers.findAll({ tenantId }),
      this.vehicles.findAll({ tenantId }),
    ]);
    const shown = drivers.filter((d) => !ownedDriverIds || ownedDriverIds.has(d.id));
    const vehicleOf = new Map(vehicles
      .filter((v) => v.assignedDriverId && (!ownedVehicleIds || ownedVehicleIds.has(v.id)))
      .map((v) => [v.assignedDriverId!, v.id]));
    const [driving, events] = await Promise.all([
      this.driving.read(tenantId, [...new Set(shown.flatMap((d) => vehicleOf.get(d.id) ?? []))], days),
      this.events.findAll(tenantId, { since: this.since(days), limit: null }),
    ]);
    return shown.map((d) => {
      const vehicleId = vehicleOf.get(d.id);
      return {
        id: d.id,
        name: d.name,
        history: buildHistory(
          vehicleId ? driving.filter((r) => r.vehicleId === vehicleId) : [],
          events.filter((e) => e.driverId === d.id),
        ),
      };
    });
  }

  private since(days: number): Date {
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  }
}
