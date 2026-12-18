import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import {
  DISPATCH_JOBS_READER,
  EMPTY_ACTIVE_JOBS_MAP,
  type DispatchActiveJobsMap,
  type DispatchJob,
  type DispatchJobsReader,
} from "../../dispatch/domain/ports/dispatch-jobs-reader.port";
import {
  VEHICLE_POSITIONS_READER,
  type VehiclePosition,
  type VehiclePositionsReader,
} from "../../reports/domain/ports/vehicle-positions-reader.port";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../devices/domain/repositories/device.repository";
import { DRIVER_REPOSITORY, type DriverRepository } from "../../drivers/domain/repositories/driver.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../vehicles/domain/repositories/vehicle.repository";
import {
  countLiveStatuses,
  liveStatusFor,
  type LiveVehicleStatus,
} from "../domain/live-status";
import { ACTIVE_JOB_STATUSES, ACTIVE_JOBS_FILTER, activeJobByVehicle } from "../domain/active-jobs";
import { applyVehicleSearch } from "../domain/vehicle-search";
import { jobDestination } from "../domain/job-destination";

/** When each fitted tracker last checked in, fix or not, by vehicle. */
export async function trackerContactByVehicle(devices: DeviceRepository, tenantId: string): Promise<Map<string, string>> {
  const fitted = await devices.findAll({ tenantId, assigned: true });
  return new Map(fitted.flatMap((device) => (device.vehicleId && device.lastSeen ? [[device.vehicleId, device.lastSeen] as const] : [])));
}

export type LiveTrackingScope = {
  tenantId: string;
  /** Set for an owner operator: only their own vehicles are visible. */
  ownedVehicleIds: Set<string> | null;
  /** The search box. Applied after assembly, over the rows the map already holds. */
  query?: string;
};

/**
 * Everything the Live Tracking map needs for its first paint.
 *
 * One call rather than one per panel: the map, the vehicle list, the status bar
 * and the geofence layer all describe the same fleet at the same instant, and
 * assembling them from separate requests makes them disagree while the page
 * settles.
 */
@Injectable()
export class LiveTrackingUseCase {
  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly drivers: DriverRepository,
    @Inject(VEHICLE_POSITIONS_READER) private readonly positions: VehiclePositionsReader,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DEVICE_REPOSITORY) private readonly devices: DeviceRepository,
  ) {}

  async execute(scope: LiveTrackingScope) {
    const [vehicles, drivers, positions, jobs, lastSeenByVehicle] = await Promise.all([
      this.vehicles.findAll({ tenantId: scope.tenantId }),
      this.drivers.findAll({ tenantId: scope.tenantId }),
      this.positions.listLatestPositions(scope.tenantId).catch(() => [] as VehiclePosition[]),
      this.dispatchJobs.listJobs(scope.tenantId, ACTIVE_JOBS_FILTER).catch(() => [] as DispatchJob[]),
      trackerContactByVehicle(this.devices, scope.tenantId).catch(() => new Map<string, string>()),
    ]);
    const jobsMap = jobs.length
      ? await this.dispatchJobs.listActiveJobsMap(scope.tenantId).catch((): DispatchActiveJobsMap => EMPTY_ACTIVE_JOBS_MAP)
      : EMPTY_ACTIVE_JOBS_MAP;
    const routeByJob = new Map(jobsMap.jobs.map((job) => [job.jobId, job]));

    const visible = (vehicles as unknown as Array<Record<string, unknown>>).filter(
      (vehicle) => scope.ownedVehicleIds === null || scope.ownedVehicleIds.has(String(vehicle["id"])),
    );

    const positionByVehicle = new Map(positions.map((position) => [position.vehicleId, position]));
    const jobByVehicle = activeJobByVehicle(jobs);
    const driverByVehicle = new Map(
      (drivers as unknown as Array<Record<string, unknown>>)
        .filter((driver) => driver["assignedVehicleId"])
        .map((driver) => [String(driver["assignedVehicleId"]), driver]),
    );

    const offlineAfterMs = this.config.liveTracking.offlineAfterMinutes * 60 * 1000;
    const now = Date.now();

    const rows = visible.map((vehicle) => {
      const id = String(vehicle["id"]);
      const position = positionByVehicle.get(id) ?? null;
      const job = jobByVehicle.get(id) ?? null;
      const driver = driverByVehicle.get(id) ?? null;
      const lastSeenAt = lastSeenByVehicle.get(id) ?? null;

      const status: LiveVehicleStatus = liveStatusFor(
        {
          lastFixAt: position?.recordedAt ?? null,
          speedKph: position?.speedKph ?? null,
          hasActiveJob: job !== null,
          lastSeenAt,
        },
        offlineAfterMs,
        now,
      );
      const route = job ? routeByJob.get(job.id) : undefined;
      const destination = job && route ? jobDestination({ status: job.status, waypoints: route.waypoints }) : null;

      return {
        vehicleId: id,
        plateNumber: (vehicle["plateNumber"] as string | null | undefined) ?? null,
        registrationNumber: vehicle["registrationNumber"] ?? null,
        make: vehicle["make"] ?? null,
        model: vehicle["model"] ?? null,
        status,
        lastSeenAt,
        /** False while the tracker checks in without a GPS lock: the position is where it was last fixed. */
        gpsFix: position !== null && now - Date.parse(position.recordedAt) <= offlineAfterMs,
        driver: driver ? { id: String(driver["id"]), name: String(driver["name"] ?? "") } : null,
        driverId: driver ? String(driver["id"]) : null,
        driverPhone: driver ? String(driver["phone"] ?? "") || null : null,
        position: position
          ? {
              lat: position.latitude,
              lng: position.longitude,
              speedKph: position.speedKph,
              heading: position.heading ?? null,
              fixedAt: position.recordedAt,
            }
          : null,
        job: job
          ? {
              id: job.id,
              reference: job.reference,
              status: job.status,
              pickupAddress: job.pickupAddress,
              dropoffAddress: job.dropoffAddress,
              deadline: job.deadline,
              destination,
            }
          : null,
        fuelLevel: position?.fuelLevel ?? null,
      };
    });

    // Counted before the search is applied: the status bar describes the fleet,
    // not the current filter.
    const counts = countLiveStatuses(rows.map((row) => row.status));

    return {
      vehicles: applyVehicleSearch(
        rows.map((row) => ({
          ...row,
          registrationNumber: (row.registrationNumber as string | null) ?? null,
          make: (row.make as string | null) ?? null,
          model: (row.model as string | null) ?? null,
          driverName: row.driver?.name ?? null,
        })),
        scope.query,
      ),
      counts,
      activeJobStatuses: [...ACTIVE_JOB_STATUSES],
      offlineAfterMinutes: this.config.liveTracking.offlineAfterMinutes,
      frameIntervalMs: this.config.liveTracking.frameIntervalMs,
      generatedAt: new Date().toISOString(),
    };
  }
}
