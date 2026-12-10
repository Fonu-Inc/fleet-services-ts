import { Inject, Injectable } from "@nestjs/common";
import { DRIVER_REPOSITORY, type DriverRepository } from "../../drivers/domain/repositories/driver.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../vehicles/domain/repositories/vehicle.repository";
import {
  VEHICLE_POSITION_REPOSITORY,
  type VehiclePosition,
  type VehiclePositionRepository,
} from "../../tracking/domain/vehicle-position.repository";
import { DISPATCH_JOBS_READER, type DispatchJobsReader } from "../domain/ports/dispatch-jobs-reader.port";
import { ACTIVE_JOB_STATUSES } from "../domain/active-job-statuses";
import { EMPTY_DRIVER_JOB_TALLY, tallyDriverJobs } from "../../drivers/domain/driver-roster";
import { pickupOf } from "./pickup-point";

export type RecommendDriversQuery = {
  /** Tonnes. Kept for older callers; requiredWeightKg wins when both are sent. */
  requiredCapacity?: number;
  requiredWeightKg?: number;
  requiredVolumeM3?: number;
  vehicleType?: string;
  pickupLat?: number;
  pickupLng?: number;
  limit?: number;
};

export type RecommendedVehicle = {
  id: string;
  plateNumber: string;
  type: string | null;
  capacity: number | null;
  status: string;
};

export type RecommendedDriver = {
  driverId: string;
  driverName: string;
  phone: string | null;
  status: string;
  assignedVehicleId: string | null;
  vehicle: RecommendedVehicle | null;
  /** Assigned jobs that were delivered, same as the roster's completedTrips. */
  completedTrips: number;
  licenseExpiryDate: string | null;
  /** False when the driver cannot take the job now; unavailableReason says why. */
  available: boolean;
  unavailableReason: string | null;
  score: number;
  distanceKm: number | null;
  reasons: string[];
};

const WEIGHTS = { availability: 0.35, capacity: 0.25, type: 0.15, proximity: 0.15, freshness: 0.1 };
const PROXIMITY_MAX_KM = 50;
const FRESH_WINDOW_MS = 3_600_000;

@Injectable()
export class RecommendDriversUseCase {
  constructor(
    @Inject(DRIVER_REPOSITORY) private readonly driverRepo: DriverRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepo: VehicleRepository,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Inject(VEHICLE_POSITION_REPOSITORY) private readonly positions: VehiclePositionRepository,
  ) {}

  async execute(
    tenantId: string,
    query: RecommendDriversQuery,
    ownedVehicleIds: ReadonlySet<string> | null = null,
  ): Promise<RecommendedDriver[]> {
    const [allDrivers, jobs] = await Promise.all([
      this.driverRepo.findAll({ tenantId }),
      this.dispatchJobs.listJobs(tenantId),
    ]);
    const tally = tallyDriverJobs(jobs);
    // Only the drivers' own vehicles matter here, not the whole fleet.
    const assignedIds = [...new Set(allDrivers.map((d) => d.assignedVehicleId).filter((id): id is string => !!id))];
    const assigned = assignedIds.length > 0 ? await this.vehicleRepo.findByIds(assignedIds, tenantId) : [];
    const vehicles = ownedVehicleIds ? assigned.filter((v) => ownedVehicleIds.has(v.id)) : assigned;
    const drivers = ownedVehicleIds
      ? allDrivers.filter((d) => d.assignedVehicleId !== null && ownedVehicleIds.has(d.assignedVehicleId))
      : allDrivers;
    const vehicleById = new Map(vehicles.map((v) => [v.id, v]));
    const busyDriverIds = new Set(
      jobs
        .filter((j) => ACTIVE_JOB_STATUSES.has(j.status))
        .map((j) => j.assignedDriverId)
        .filter((id): id is string => !!id),
    );
    const limit = query.limit && query.limit > 0 ? query.limit : 10;
    const fixes = await this.positions.findByVehicleIds(tenantId, [...vehicleById.keys()], pickupOf(query));

    const today = new Date().toISOString().slice(0, 10);
    const ranked = drivers
      .filter((d) => d.status !== "suspended")
      .map((d) => {
        const vehicle = vehicleById.get(d.assignedVehicleId ?? "") ?? null;
        const ranked = this.rank(d, vehicle, vehicle ? fixes.get(vehicle.id) : undefined, query, busyDriverIds.has(d.id), today);
        return { ...ranked, completedTrips: (tally.get(d.id) ?? EMPTY_DRIVER_JOB_TALLY).completedTrips };
      })
      .sort((a, b) => Number(b.available) - Number(a.available) || b.score - a.score);

    return ranked.slice(0, limit);
  }

  private rank(
    driver: { id: string; name: string; phone: string; status: string; assignedVehicleId: string | null; licenseExpiryDate: string | null },
    vehicle: {
      id: string;
      plateNumber: string;
      type: string | null;
      capacity: number | null;
      capacityWeightKg: number | null;
      capacityVolumeM3: number | null;
      status: string;
    } | null,
    fix: VehiclePosition | undefined,
    query: RecommendDriversQuery,
    onActiveJob: boolean,
    today: string,
  ): Omit<RecommendedDriver, "completedTrips"> {
    const reasons: string[] = [];

    const unavailableReason = driverUnavailableReason(driver, onActiveJob, today);
    const availability = unavailableReason ? 0 : driver.status === "available" ? 1 : 0.6;
    reasons.push(unavailableReason ?? driver.status);

    let capacity = 0.7;
    const requiredKg = requiredWeightKg(query);
    const requiredM3 = query.requiredVolumeM3 && query.requiredVolumeM3 > 0 ? query.requiredVolumeM3 : null;
    if (!vehicle) {
      capacity = 0;
      reasons.push("no assigned vehicle");
    } else {
      // The tighter of weight and volume decides: a load can fit one and not the other.
      const fits: number[] = [];
      if (vehicle.capacityWeightKg != null && requiredKg) {
        fits.push(vehicle.capacityWeightKg >= requiredKg ? 1 : Math.max(0, vehicle.capacityWeightKg / requiredKg));
        reasons.push(`capacity ${vehicle.capacityWeightKg}kg vs ${requiredKg}kg needed`);
      }
      if (vehicle.capacityVolumeM3 != null && requiredM3) {
        fits.push(vehicle.capacityVolumeM3 >= requiredM3 ? 1 : Math.max(0, vehicle.capacityVolumeM3 / requiredM3));
        reasons.push(`volume ${vehicle.capacityVolumeM3}m³ vs ${requiredM3}m³ needed`);
      }
      if (fits.length > 0) capacity = Math.min(...fits);
    }

    let type = 0.7;
    if (query.vehicleType && vehicle?.type) {
      type = vehicle.type === query.vehicleType ? 1 : 0.3;
      if (type === 1) reasons.push(`type match: ${vehicle.type}`);
    } else if (query.vehicleType && !vehicle?.type) {
      type = 0.3;
    }

    let proximity = 0.5;
    const distanceKm = fix?.distanceKm ?? null;
    if (distanceKm != null) {
      proximity = Math.max(0, 1 - distanceKm / PROXIMITY_MAX_KM);
      reasons.push(`${distanceKm.toFixed(1)}km away`);
    }

    let freshness = 0.3;
    if (fix && Date.now() - fix.lastSeen <= FRESH_WINDOW_MS) {
      freshness = 1;
      reasons.push("recently seen");
    }

    const score = Math.round(
      100 *
        (availability * WEIGHTS.availability +
          capacity * WEIGHTS.capacity +
          type * WEIGHTS.type +
          proximity * WEIGHTS.proximity +
          freshness * WEIGHTS.freshness),
    );

    return {
      driverId: driver.id,
      driverName: driver.name,
      phone: driver.phone || null,
      status: driver.status,
      assignedVehicleId: driver.assignedVehicleId,
      vehicle: vehicle
        ? { id: vehicle.id, plateNumber: vehicle.plateNumber, type: vehicle.type, capacity: vehicle.capacity, status: vehicle.status }
        : null,
      licenseExpiryDate: driver.licenseExpiryDate,
      available: unavailableReason === null,
      unavailableReason,
      score,
      distanceKm: distanceKm == null ? null : Math.round(distanceKm * 10) / 10,
      reasons,
    };
  }
}

/** Why the driver cannot be put on a job now, or null when they can. */
function driverUnavailableReason(
  driver: { status: string; licenseExpiryDate: string | null },
  onActiveJob: boolean,
  today: string,
): string | null {
  const expiry = driver.licenseExpiryDate?.slice(0, 10);
  if (expiry && expiry < today) return `licence expired on ${expiry}`;
  if (onActiveJob) return "on active dispatch job";
  if (driver.status !== "available" && driver.status !== "active") return driver.status;
  return null;
}

function requiredWeightKg(query: RecommendDriversQuery): number | null {
  if (query.requiredWeightKg && query.requiredWeightKg > 0) return query.requiredWeightKg;
  if (query.requiredCapacity && query.requiredCapacity > 0) return query.requiredCapacity * 1000;
  return null;
}
