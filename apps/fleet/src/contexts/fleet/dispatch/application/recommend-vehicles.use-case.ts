import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  MAINTENANCE_RECORD_REPOSITORY,
  type MaintenanceRecordRepository,
} from "../../../../maintenance-record.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../vehicles/domain/repositories/vehicle.repository";
import {
  VEHICLE_POSITION_REPOSITORY,
  type VehiclePosition,
  type VehiclePositionRepository,
} from "../../tracking/domain/vehicle-position.repository";
import { DISPATCH_JOBS_READER, type DispatchJobsReader } from "../domain/ports/dispatch-jobs-reader.port";
import { ACTIVE_JOB_STATUSES } from "../domain/active-job-statuses";
import { pickupOf } from "./pickup-point";
import { SharedRead } from "../../../../utils/shared-read";

export type RecommendVehiclesQuery = {
  requiredWeightKg?: number;
  requiredVolumeM3?: number;
  vehicleType?: string;
  fuelType?: string;
  pickupLat?: number;
  pickupLng?: number;
  limit?: number;
  page?: number;
  query?: string;
};

export type RecommendedVehicleRank = {
  vehicleId: string;
  plateNumber: string;
  make: string | null;
  model: string;
  year: number | null;
  type: string | null;
  fuelType: string | null;
  status: string;
  capacityWeightKg: number | null;
  capacityVolumeM3: number | null;
  /** False when the vehicle cannot take the job now; unavailableReason says why. */
  available: boolean;
  unavailableReason: string | null;
  score: number;
  distanceKm: number | null;
  reasons: string[];
};

type Candidate = {
  id: string;
  plateNumber: string;
  make: string | null;
  model: string;
  year: number | null;
  type: string | null;
  fuelType?: string | null;
  status: string;
  capacityWeightKg: number | null;
  capacityVolumeM3: number | null;
};

type Factor = { value: number; reason?: string };

const WEIGHTS = { availability: 0.35, capacity: 0.25, type: 0.1, fuel: 0.05, proximity: 0.15, freshness: 0.1 };
const PROXIMITY_MAX_KM = 50;
const FRESH_WINDOW_MS = 3_600_000;
// Busy vehicles come from paging every active job out of dispatch; a short cache keeps paging and search snappy.
const BUSY_CACHE_MS = 15_000;

/**
 * Ranks vehicles for a job the way recommend-drivers ranks drivers. A vehicle
 * on an active job, in the workshop or out of service is kept but marked
 * unavailable and listed last, so the dispatcher still sees why.
 */
@Injectable()
export class RecommendVehiclesUseCase {
  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepo: VehicleRepository,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Inject(VEHICLE_POSITION_REPOSITORY) private readonly positions: VehiclePositionRepository,
    @Optional() @Inject(MAINTENANCE_RECORD_REPOSITORY) private readonly maintenance?: MaintenanceRecordRepository,
  ) {}

  private readonly busyCache = new Map<string, { at: number; ids: Set<string> }>();
  // The full ranking for one tenant and query; every page of the scrolling list reads the same one.
  private readonly rankings = new SharedRead<RecommendedVehicleRank[]>(BUSY_CACHE_MS);

  async execute(
    tenantId: string,
    query: RecommendVehiclesQuery,
    ownedVehicleIds: ReadonlySet<string> | null = null,
  ): Promise<RecommendedVehicleRank[]> {
    const limit = query.limit && query.limit > 0 ? query.limit : 10;
    return (await this.rankAll(tenantId, query, ownedVehicleIds)).slice(0, limit);
  }

  /** One page of the full ranking, for a list that loads as the user scrolls. */
  async executePage(
    tenantId: string,
    query: RecommendVehiclesQuery,
    ownedVehicleIds: ReadonlySet<string> | null = null,
  ): Promise<{ items: RecommendedVehicleRank[]; total: number }> {
    const limit = query.limit && query.limit > 0 ? query.limit : 20;
    const page = query.page && query.page > 0 ? query.page : 1;
    const ranked = await this.rankAll(tenantId, query, ownedVehicleIds);
    return { items: ranked.slice((page - 1) * limit, page * limit), total: ranked.length };
  }

  private rankAll(
    tenantId: string,
    query: RecommendVehiclesQuery,
    ownedVehicleIds: ReadonlySet<string> | null,
  ): Promise<RecommendedVehicleRank[]> {
    const { limit: _limit, page: _page, ...rest } = query;
    const owned = ownedVehicleIds ? [...ownedVehicleIds].sort().join(",") : "*";
    const key = `${tenantId}|${owned}|${JSON.stringify(Object.entries(rest).sort())}`;
    return this.rankings.get(key, () => this.rankFresh(tenantId, query, ownedVehicleIds));
  }

  private async rankFresh(
    tenantId: string,
    query: RecommendVehiclesQuery,
    ownedVehicleIds: ReadonlySet<string> | null,
  ): Promise<RecommendedVehicleRank[]> {
    const [allVehicles, busy, workshop] = await Promise.all([
      this.vehicleRepo.findAll({ tenantId }),
      this.busyVehicleIds(tenantId),
      this.maintenance?.findAllByTenant(tenantId, { status: "in_progress" }) ?? [],
    ]);
    const inWorkshop = new Map(workshop.map((record) => [record.vehicleId, record.maintenanceType]));
    const needle = query.query?.trim().toLowerCase();
    const vehicles = allVehicles.filter((v) =>
      (!ownedVehicleIds || ownedVehicleIds.has(v.id))
      && (!needle || [v.plateNumber, v.make, v.model].some((field) => field?.toLowerCase().includes(needle))));
    const fixes = await this.positions.findByVehicleIds(tenantId, vehicles.map((v) => v.id), pickupOf(query));

    return vehicles
      .map((vehicle) => this.rank(vehicle, fixes.get(vehicle.id), query, busy.has(vehicle.id), inWorkshop.get(vehicle.id)))
      .sort((a, b) => Number(b.available) - Number(a.available) || b.score - a.score);
  }

  private async busyVehicleIds(tenantId: string): Promise<Set<string>> {
    const hit = this.busyCache.get(tenantId);
    if (hit && Date.now() - hit.at < BUSY_CACHE_MS) return hit.ids;
    const jobs = await this.dispatchJobs.listJobs(tenantId, { status: [...ACTIVE_JOB_STATUSES].join(",") });
    const ids = new Set(
      jobs
        .filter((job) => ACTIVE_JOB_STATUSES.has(job.status))
        .map((job) => job.assignedVehicleId)
        .filter((id): id is string => !!id),
    );
    this.busyCache.set(tenantId, { at: Date.now(), ids });
    return ids;
  }

  private rank(
    vehicle: Candidate,
    fix: VehiclePosition | undefined,
    query: RecommendVehiclesQuery,
    onActiveJob: boolean,
    workshopWork: string | undefined,
  ): RecommendedVehicleRank {
    const distanceKm = fix?.distanceKm ?? null;
    const unavailableReason = vehicleUnavailableReason(vehicle, onActiveJob, workshopWork);
    const factors = {
      availability: unavailableReason ? { value: 0, reason: unavailableReason } : { value: 1, reason: "free" },
      capacity: capacityFit(vehicle, query),
      type: match(vehicle.type, query.vehicleType, "type"),
      fuel: match(vehicle.fuelType ?? null, query.fuelType, "fuel"),
      proximity: proximityOf(distanceKm),
      freshness: freshnessOf(fix?.lastSeen),
    };
    const score = Object.entries(factors).reduce(
      (total, [name, factor]) => total + factor.value * WEIGHTS[name as keyof typeof WEIGHTS],
      0,
    );

    return {
      vehicleId: vehicle.id,
      plateNumber: vehicle.plateNumber,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      type: vehicle.type,
      fuelType: vehicle.fuelType ?? null,
      status: vehicle.status,
      capacityWeightKg: vehicle.capacityWeightKg,
      capacityVolumeM3: vehicle.capacityVolumeM3,
      available: unavailableReason === null,
      unavailableReason,
      score: Math.round(100 * score),
      distanceKm: distanceKm == null ? null : Math.round(distanceKm * 10) / 10,
      reasons: Object.values(factors).flatMap((factor) => (factor.reason ? [factor.reason] : [])),
    };
  }
}

/** Why the vehicle cannot be put on a job now, or null when it can. */
function vehicleUnavailableReason(vehicle: Candidate, onActiveJob: boolean, workshopWork: string | undefined): string | null {
  if (onActiveJob) return "on active dispatch job";
  if (workshopWork !== undefined) return `in workshop: ${workshopWork || "maintenance"}`;
  if (vehicle.status !== "active") return vehicle.status;
  return null;
}

/** The tighter of weight and volume decides: a load can fit one and not the other. */
function capacityFit(vehicle: Candidate, query: RecommendVehiclesQuery): Factor {
  const fits: Factor[] = [];
  if (query.requiredWeightKg && query.requiredWeightKg > 0) {
    fits.push(fitOf(vehicle.capacityWeightKg, query.requiredWeightKg, "capacity", "kg"));
  }
  if (query.requiredVolumeM3 && query.requiredVolumeM3 > 0) {
    fits.push(fitOf(vehicle.capacityVolumeM3, query.requiredVolumeM3, "volume", "m³"));
  }
  if (fits.length === 0) return { value: 0.7 };
  return { value: Math.min(...fits.map((fit) => fit.value)), reason: fits.map((fit) => fit.reason).join(", ") };
}

function fitOf(capacity: number | null, required: number, label: string, unit: string): Factor {
  if (capacity == null) return { value: 0.3, reason: `${label} unknown` };
  const value = capacity >= required ? 1 : Math.max(0, capacity / required);
  return { value, reason: `${label} ${capacity}${unit} vs ${required}${unit} needed` };
}

function match(actual: string | null, wanted: string | undefined, label: string): Factor {
  if (!wanted) return { value: 0.7 };
  if (actual === wanted) return { value: 1, reason: `${label} match: ${actual}` };
  return { value: 0.3 };
}

function proximityOf(distanceKm: number | null): Factor {
  if (distanceKm == null) return { value: 0.5 };
  return { value: Math.max(0, 1 - distanceKm / PROXIMITY_MAX_KM), reason: `${distanceKm.toFixed(1)}km away` };
}

function freshnessOf(lastSeen: number | undefined): Factor {
  if (lastSeen != null && Date.now() - lastSeen <= FRESH_WINDOW_MS) return { value: 1, reason: "recently seen" };
  return { value: 0.3 };
}
