import { Inject, Injectable, Optional } from "@nestjs/common";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { DISPATCH_JOBS_READER, type DispatchJobsReader } from "./contexts/fleet/dispatch/domain/ports/dispatch-jobs-reader.port";
import type { AnalyticsRange } from "./contexts/fleet/reports/domain/analytics-range";
import { buildUtilizationRows, summarizeUtilization } from "./contexts/fleet/reports/domain/utilization";
import { HttpDailyDrivingReader } from "./contexts/fleet/reports/infrastructure/http-daily-driving.reader";

type AllowedVehicleIds = ReadonlySet<string> | null | undefined;

const DAY_MS = 86_400_000;
const MAX_DRIVING_DAYS = 92;

@Injectable()
export class FleetUtilizationUseCase {
  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepo: VehicleRepository,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Optional() @Inject(HttpDailyDrivingReader) private readonly driving?: HttpDailyDrivingReader,
  ) {}

  /** One vehicle read, one job read and one daily-driving read for the whole report, grouped per vehicle in memory. */
  async report(tenantId: string, range: AnalyticsRange, allowed?: AllowedVehicleIds, now: number = Date.now()) {
    const [vehicles, jobs] = await Promise.all([
      this.vehicleRepo.findAll({ tenantId }),
      this.dispatchJobs.listJobs(tenantId),
    ]);
    const visible = allowed ? vehicles.filter((vehicle) => allowed.has(vehicle.id)) : vehicles;
    // Daily driving is read back from today, so cover the range start; days outside the range are dropped later.
    const days = Math.min(MAX_DRIVING_DAYS, Math.max(1, Math.floor(now / DAY_MS) - Math.floor(Date.parse(range.from) / DAY_MS) + 1));
    const driving = this.driving ? await this.driving.read(tenantId, visible.map((vehicle) => vehicle.id), days) : [];
    const { rows, daily } = buildUtilizationRows(
      visible.map((vehicle) => ({
        id: vehicle.id,
        plateNumber: vehicle.plateNumber,
        make: vehicle.make,
        model: vehicle.model,
        status: vehicle.status,
        type: vehicle.type,
      })),
      jobs,
      range,
      now,
      driving,
    );
    return {
      from: range.from,
      to: range.to,
      days: range.days,
      summary: summarizeUtilization(rows),
      vehicles: rows.sort((a, b) => b.utilizationPercent - a.utilizationPercent),
      daily,
    };
  }
}
