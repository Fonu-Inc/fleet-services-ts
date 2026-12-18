import { Inject, Injectable, Optional } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../vehicles/domain/repositories/vehicle.repository";
import { DRIVER_REPOSITORY, type DriverRepository } from "../../drivers/domain/repositories/driver.repository";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../devices/domain/repositories/device.repository";
import { trackerContactByVehicle } from "../../tracking/application/live-tracking.use-case";
import {
  DISPATCH_JOBS_READER,
  type DispatchActiveJobsMap,
  type DispatchJob,
  type DispatchJobsReader,
} from "../../dispatch/domain/ports/dispatch-jobs-reader.port";
import { ALERT_REPOSITORY, type AlertRepository } from "../../alerts/domain/alert.repository";
import type { Alert } from "../../alerts/domain/alert.entity";
import {
  VEHICLE_POSITIONS_READER,
  type VehiclePosition,
  type VehiclePositionsReader,
} from "../domain/ports/vehicle-positions-reader.port";
import { RECENT_CHATS_READER, type RecentChatsReader } from "../domain/ports/recent-chats-reader.port";
import { regionForPosition } from "../domain/region-from-position";
import { MOVING_SPEED_KPH } from "../../tracking/domain/live-status";
import type { OverviewScope } from "../domain/overview-scope";
import { AuditLogService } from "../../../../audit-log.service";

// The design shows five rows per list, ten for the activity feed. Enforced here
// rather than by the caller: an overview that can be asked for everything is a
// listing endpoint wearing a dashboard's name.
const LIST_LIMIT = 5;
const JOB_LIST_LIMIT = 8;
const ACTIVITY_LIMIT = 10;
// Owner operators are filtered after the audit read, so the scan has to be
// wider than the feed or a neighbouring operator's events could fill it.
const ACTIVITY_SCAN_LIMIT = ACTIVITY_LIMIT * 5;

const COMPLETED_JOB_STATUSES = new Set(["delivered", "completed"]);
const ACTIVE_VEHICLE_STATUSES = new Set(["active"]);
// Dispatch's map only carries its own busy statuses; an in-progress job may
// arrive from the jobs list instead, so both sources are checked.
const OPERATIONAL_JOB_STATUSES = new Set([
  "assigned",
  "accepted",
  "en_route",
  "en-route",
  "arrived",
  "arrived_pickup",
  "loaded",
  "in_progress",
  "arrived_dropoff",
]);

type OverviewVehicle = Awaited<ReturnType<VehicleRepository["findAll"]>>[number];
type OverviewDriver = Awaited<ReturnType<DriverRepository["findAll"]>>[number];
type OverviewAuditEntry = Awaited<ReturnType<AuditLogService["query"]>>[number];

type OperationalJob = {
  jobId: string;
  reference: string;
  status: string;
  driverId: string | null;
  pickupAddress: string | null;
  dropoffAddress: string | null;
};

/** Jobs and activity are narrowed to [from, to); counts of vehicles, drivers and devices stay current. */
export type OverviewWindow = { from?: Date; to?: Date };

/** An individual owner operator runs no jobs, so every reporting vehicle counts as in operation. */
export type OverviewOptions = { individual?: boolean };

type ActivityItem = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  occurredAt: string;
  title: string;
  description: string | null;
  /** Alert rows only: the alert, so the client can word it and open its details. */
  alert?: {
    id: string;
    type: string;
    severity: string;
    status: string;
    vehicleId: string | null;
    details: Record<string, unknown>;
    triggeredAt: string;
  };
  /** The vehicle the row is about, when it is one of the caller's. */
  vehicle?: { id: string; label: string; plateNumber: string };
};

@Injectable()
export class OverviewUseCase {
  private readonly cache = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepo: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly driverRepo: DriverRepository,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Inject(ALERT_REPOSITORY) private readonly alertRepo: AlertRepository,
    @Inject(VEHICLE_POSITIONS_READER) private readonly positions: VehiclePositionsReader,
    @Inject(RECENT_CHATS_READER) private readonly chats: RecentChatsReader,
    @Inject(AuditLogService) private readonly auditLog: AuditLogService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(DEVICE_REPOSITORY) private readonly devices?: DeviceRepository,
  ) {}

  async execute(scope: OverviewScope, window: OverviewWindow = {}, options: OverviewOptions = {}) {
    const key = `${scope.tenantId}:${scope.ownerOperatorId ?? "*"}:${options.individual ? "i" : ""}:${window.from?.toISOString() ?? ""}:${window.to?.toISOString() ?? ""}`;
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value as Awaited<ReturnType<OverviewUseCase["build"]>>;
    }

    const value = await this.build(scope, window, options);
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + this.config.overview.cacheTtlSeconds * 1000,
    });
    return value;
  }

  private async build(scope: OverviewScope, window: OverviewWindow, options: OverviewOptions = {}) {
    const created = { createdFrom: window.from?.toISOString(), createdTo: window.to?.toISOString() };
    const [vehicles, drivers, jobs, alerts, positions, chats, activity, activeJobsMap, jobsPage, lastSeen] = await Promise.all([
      this.vehicleRepo.findAll({ tenantId: scope.tenantId }),
      this.driverRepo.findAll({ tenantId: scope.tenantId }),
      this.dispatchJobs.listJobs(scope.tenantId),
      this.alertRepo.findAll(scope.tenantId),
      this.positions.listLatestPositions(scope.tenantId),
      this.chats.listRecentChats(scope.tenantId, LIST_LIMIT),
      this.auditLog.query(scope.tenantId, { limit: ACTIVITY_SCAN_LIMIT, from: window.from?.toISOString(), to: window.to?.toISOString() }),
      this.dispatchJobs.listActiveJobsMap(scope.tenantId),
      // Dispatch counts every matching job itself, so the total is not limited to the jobs list read above.
      this.dispatchJobs.pageJobs(scope.tenantId, created, JOB_LIST_LIMIT),
      this.devices ? trackerContactByVehicle(this.devices, scope.tenantId).catch(() => new Map<string, string>()) : new Map<string, string>(),
    ]);

    // Owner operators are pinned to their own records before anything is
    // counted, so no total in this response can include a neighbour's asset.
    const ownedVehicles = vehicles.filter(
      (vehicle) => scope.ownerOperatorId === null || vehicle.ownerOperatorId === scope.ownerOperatorId,
    );
    const ownedVehicleIds = new Set(ownedVehicles.map((vehicle) => vehicle.id));
    const ownedDrivers = drivers.filter(
      (driver) =>
        scope.ownerOperatorId === null ||
        (driver.assignedVehicleId !== null && ownedVehicleIds.has(driver.assignedVehicleId)),
    );
    const ownedDriverIds = new Set(ownedDrivers.map((driver) => driver.id));
    const ownedJobs = jobs.filter((job) => this.jobBelongsToScope(job, scope, ownedVehicleIds, ownedDriverIds));
    const ownedAlerts = alerts.filter(
      (alert) => scope.ownerOperatorId === null || (alert.vehicleId !== null && ownedVehicleIds.has(alert.vehicleId)),
    );
    const ownedPositions = positions.filter(
      (position) => scope.ownerOperatorId === null || ownedVehicleIds.has(position.vehicleId),
    );
    const ownedMap = this.scopeActiveJobsMap(activeJobsMap, scope, ownedVehicleIds, ownedDriverIds);
    const inWindow = (iso: string | null | undefined) => {
      const at = Date.parse(iso ?? "");
      if (!Number.isFinite(at)) return !window.from && !window.to;
      return (!window.from || at >= window.from.getTime()) && (!window.to || at < window.to.getTime());
    };
    const windowJobs = ownedJobs.filter((job) => inWindow(job.createdAt));
    // A guest owner operator's jobs are picked out of the tenant's list, so they are counted here, not by dispatch.
    const jobsTotal = jobsPage === null ? 0 : scope.ownerOperatorId === null ? jobsPage.total : windowJobs.length;
    const recentJobs = scope.ownerOperatorId === null && jobsPage !== null ? jobsPage.jobs : windowJobs;

    return {
      cards: {
        totalVehicles: ownedVehicles.length,
        totalVehiclesInService: ownedVehicles.filter((vehicle) => vehicle.status !== "decommissioned").length,
        totalJobs: jobsTotal,
        /** False when dispatch could not be read, so totalJobs and the jobs list are not the real figures. */
        jobsAvailable: jobsPage !== null,
        totalDrivers: ownedDrivers.length,
        revenueThisMonthNgn: this.revenueThisMonth(ownedJobs),
      },
      map: ownedMap,
      jobs: {
        total: jobsTotal,
        items: this.recentJobs(recentJobs),
      },
      vehicles: {
        total: ownedVehicles.length,
        items: ownedVehicles.slice(0, LIST_LIMIT).map((vehicle) => ({
          id: vehicle.id,
          plateNumber: vehicle.plateNumber,
          make: vehicle.make,
          model: vehicle.model,
          year: vehicle.year,
          status: vehicle.status,
        })),
      },
      vehiclesInOperation: this.vehiclesInOperation(
        ownedVehicles,
        ownedDrivers,
        ownedJobs,
        ownedMap,
        ownedPositions,
        lastSeen,
        options.individual === true,
      ),
      drivers: {
        total: ownedDrivers.length,
        items: ownedDrivers.slice(0, LIST_LIMIT).map((driver) => ({
          id: driver.id,
          name: driver.name,
          phone: driver.phone ?? null,
          licenseNumber: driver.licenseNumber,
          status: driver.status,
          performanceScore: driver.performanceScore ?? null,
        })),
      },
      fleetUtilization: this.fleetUtilization(ownedVehicles, ownedPositions, lastSeen),
      alerts: this.recentAlerts(ownedAlerts),
      recentActivity: this.recentActivity(activity, {
        scope,
        inWindow,
        jobs: ownedJobs,
        vehicles: ownedVehicles,
        drivers: ownedDrivers,
        alerts: ownedAlerts,
        ownedVehicleIds,
      }),
      // Chats are the organisation's inbox, not tied to a vehicle, so a guest owner operator gets none.
      recentChats: scope.ownerOperatorId === null ? chats : [],
      generatedAt: new Date().toISOString(),
    };
  }

  private jobBelongsToScope(
    job: DispatchJob,
    scope: OverviewScope,
    ownedVehicleIds: Set<string>,
    ownedDriverIds: Set<string>,
  ): boolean {
    if (scope.ownerOperatorId === null) return true;
    if (job.assignedVehicleId !== null && ownedVehicleIds.has(job.assignedVehicleId)) return true;
    return job.assignedDriverId !== null && ownedDriverIds.has(job.assignedDriverId);
  }

  private scopeActiveJobsMap(
    map: DispatchActiveJobsMap,
    scope: OverviewScope,
    ownedVehicleIds: Set<string>,
    ownedDriverIds: Set<string>,
  ): DispatchActiveJobsMap {
    if (scope.ownerOperatorId === null) return map;

    const jobs = map.jobs.filter(
      (job) =>
        (job.assignedVehicleId !== null && ownedVehicleIds.has(job.assignedVehicleId)) ||
        (job.assignedDriverId !== null && ownedDriverIds.has(job.assignedDriverId)),
    );

    // Counts are recomputed rather than reused: dispatch counted the whole
    // tenant, and an owner operator must not be told how busy it is.
    const counts = { activeDeliveries: jobs.length, stops: 0, pickups: 0, dropoffs: 0 };
    for (const job of jobs) {
      for (const waypoint of job.waypoints) {
        counts.stops += 1;
        if (waypoint.type === "pickup") counts.pickups += 1;
        if (waypoint.type === "dropoff") counts.dropoffs += 1;
      }
    }
    return { jobs, counts };
  }

  private revenueThisMonth(jobs: DispatchJob[]): number {
    const now = new Date();
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);

    return jobs
      .filter((job) => {
        if (!COMPLETED_JOB_STATUSES.has(job.status)) return false;
        const completedAt = Date.parse(job.punctuality?.completedAt || job.updatedAt);
        return Number.isFinite(completedAt) && completedAt >= monthStart;
      })
      .reduce((total, job) => total + (job.amountNgn ?? 0), 0);
  }

  private recentJobs(jobs: DispatchJob[]) {
    return [...jobs]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, JOB_LIST_LIMIT)
      .map((job) => ({
        id: job.id,
        reference: job.reference,
        status: job.status,
        pickupAddress: job.pickupAddress,
        dropoffAddress: job.dropoffAddress,
        amountNgn: job.amountNgn,
        createdAt: job.createdAt,
        pickupStart: job.pickupStart ?? null,
      }));
  }

  /**
   * Vehicles running an active job, with the driver and route, then vehicles
   * with no job that live tracking shows driving. For an individual owner
   * operator, who has no jobs, a parked vehicle whose tracker is reporting counts too.
   * Dispatch's map is the freshest source for a job's waypoints; the jobs list
   * covers the in-progress statuses the map does not carry.
   */
  private vehiclesInOperation(
    vehicles: OverviewVehicle[],
    drivers: OverviewDriver[],
    jobs: DispatchJob[],
    activeJobsMap: DispatchActiveJobsMap,
    positions: VehiclePosition[],
    lastSeen: Map<string, string>,
    individual = false,
  ) {
    const jobByVehicle = new Map<string, OperationalJob>();

    for (const job of activeJobsMap.jobs) {
      if (!job.assignedVehicleId || jobByVehicle.has(job.assignedVehicleId)) continue;
      const pickup = job.waypoints.find((waypoint) => waypoint.type === "pickup")?.address
        ?? job.waypoints[0]?.address
        ?? null;
      const dropoff = [...job.waypoints].reverse().find((waypoint) => waypoint.type === "dropoff")?.address
        ?? job.waypoints[job.waypoints.length - 1]?.address
        ?? null;
      jobByVehicle.set(job.assignedVehicleId, {
        jobId: job.jobId,
        reference: job.reference,
        status: job.status,
        driverId: job.assignedDriverId,
        pickupAddress: pickup,
        dropoffAddress: dropoff,
      });
    }

    for (const job of [...jobs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))) {
      if (!job.assignedVehicleId || jobByVehicle.has(job.assignedVehicleId)) continue;
      if (!OPERATIONAL_JOB_STATUSES.has(job.status)) continue;
      jobByVehicle.set(job.assignedVehicleId, {
        jobId: job.id,
        reference: job.reference,
        status: job.status,
        driverId: job.assignedDriverId,
        pickupAddress: job.pickupAddress,
        dropoffAddress: job.dropoffAddress,
      });
    }

    const offlineAfterMs = this.config.liveTracking.offlineAfterMinutes * 60 * 1000;
    const fresh = (at: string | undefined) => Date.now() - Date.parse(at ?? "") <= offlineAfterMs;
    // A tracker checking in without a fix is still connected; it just is not counted as moving.
    const reporting = positions.filter((p) => fresh(p.recordedAt) || fresh(lastSeen.get(p.vehicleId)));
    const moving = new Set(reporting.filter((p) => fresh(p.recordedAt) && (p.speedKph ?? 0) > MOVING_SPEED_KPH).map((p) => p.vehicleId));
    const tracked = individual ? new Set(reporting.map((p) => p.vehicleId)) : moving;

    const driverById = new Map(drivers.map((driver) => [driver.id, driver]));
    const items = vehicles
      .filter((vehicle) => jobByVehicle.has(vehicle.id) || tracked.has(vehicle.id))
      .sort((a, b) =>
        Number(jobByVehicle.has(b.id)) - Number(jobByVehicle.has(a.id))
        || Number(moving.has(b.id)) - Number(moving.has(a.id)))
      .map((vehicle) => {
        const job = jobByVehicle.get(vehicle.id);
        const driverId = job?.driverId ?? vehicle.assignedDriverId;
        return {
          source: job ? ("job" as const) : ("tracking" as const),
          jobStatus: job?.status ?? null,
          motion: moving.has(vehicle.id) ? ("driving" as const) : tracked.has(vehicle.id) ? ("idle" as const) : null,
          vehicleId: vehicle.id,
          plateNumber: vehicle.plateNumber,
          driverId,
          driverName: driverId ? driverById.get(driverId)?.name ?? null : null,
          jobId: job?.jobId ?? null,
          jobReference: job?.reference ?? null,
          pickupAddress: job?.pickupAddress ?? null,
          dropoffAddress: job?.dropoffAddress ?? null,
          status: vehicle.status,
        };
      });

    return { total: items.length, items };
  }

  /**
   * The activity card mixes the audit trail with the current records: real
   * events when they exist, and the latest job/vehicle/driver state when the
   * audit log is empty (seeded tenants, older records). Audit rows are scoped
   * before they are mapped so an owner operator never sees a neighbour's feed.
   */
  private recentActivity(
    entries: OverviewAuditEntry[],
    context: {
      scope: OverviewScope;
      inWindow: (iso: string | null | undefined) => boolean;
      jobs: DispatchJob[];
      vehicles: OverviewVehicle[];
      drivers: OverviewDriver[];
      alerts: Alert[];
      ownedVehicleIds: Set<string>;
    },
  ): ActivityItem[] {
    const jobById = new Map(context.jobs.map((job) => [job.id, job]));
    const vehicleById = new Map(context.vehicles.map((vehicle) => [vehicle.id, vehicle]));
    const driverById = new Map(context.drivers.map((driver) => [driver.id, driver]));
    const alertById = new Map(context.alerts.map((alert) => [alert.id, alert]));

    const visible = entries.filter((entry) => {
      if (entry.entityType === "job") return jobById.has(entry.entityId);
      if (entry.entityType === "vehicle") return vehicleById.has(entry.entityId);
      if (entry.entityType === "driver") return driverById.has(entry.entityId);
      if (context.scope.ownerOperatorId === null) return true;

      if (entry.entityType === "alert") {
        const vehicleId = typeof entry.metadata?.vehicleId === "string"
          ? entry.metadata.vehicleId
          : alertById.get(entry.entityId)?.vehicleId ?? null;
        return vehicleId !== null && context.ownedVehicleIds.has(vehicleId);
      }

      // Anything else cannot be proven to belong to this operator, so it is
      // left out rather than guessed at.
      return false;
    });

    const mapped = visible.map((entry) => this.describeActivity(entry, jobById, vehicleById, driverById, alertById));
    const seen = new Set(mapped.map((item) => `${item.entityType}:${item.entityId}`));
    const snapshot = this.snapshotActivity(context.jobs, context.vehicles, context.drivers)
      .filter((item) => !seen.has(`${item.entityType}:${item.entityId}`) && context.inWindow(item.occurredAt));

    return [...mapped, ...snapshot]
      .sort((a, b) => (Date.parse(b.occurredAt) || 0) - (Date.parse(a.occurredAt) || 0))
      .slice(0, ACTIVITY_LIMIT);
  }

  private describeActivity(
    entry: OverviewAuditEntry,
    jobById: Map<string, DispatchJob>,
    vehicleById: Map<string, OverviewVehicle>,
    driverById: Map<string, OverviewDriver>,
    alertById: Map<string, Alert>,
  ): ActivityItem {
    const job = jobById.get(entry.entityId);
    if (job) {
      const status = this.entryStatus(entry) ?? job.status;
      return this.activityItem(entry, `Job ${this.statusLabel(status)}`, this.route(job.pickupAddress, job.dropoffAddress));
    }

    const vehicle = vehicleById.get(entry.entityId);
    if (vehicle) {
      return {
        ...this.activityItem(
          entry,
          `${vehicle.plateNumber} is ${this.statusLabel(vehicle.status)}`,
          [vehicle.make, vehicle.model].filter(Boolean).join(" ") || null,
        ),
        vehicle: this.vehicleRef(vehicle),
      };
    }

    const driver = driverById.get(entry.entityId);
    if (driver) {
      return this.activityItem(
        entry,
        `${driver.name} is ${this.statusLabel(driver.status)}`,
        driver.phone ?? "Driver account",
      );
    }

    if (entry.entityType === "alert") {
      const alert = alertById.get(entry.entityId);
      if (!alert) return this.activityItem(entry, this.alertActionPrefix(entry.action) ?? "Fleet alert triggered", null);
      const alertVehicle = alert.vehicleId ? vehicleById.get(alert.vehicleId) : undefined;
      const text = alertActivityText(alert, alertVehicle ? this.vehicleLabel(alertVehicle) : null);
      const prefix = this.alertActionPrefix(entry.action);
      return {
        ...this.activityItem(entry, prefix ? `${prefix}: ${text.title}` : text.title, text.description),
        alert: {
          id: alert.id,
          type: alert.type,
          severity: alert.severity,
          status: alert.status,
          vehicleId: alert.vehicleId,
          details: alert.details,
          triggeredAt: alert.triggeredAt.toISOString(),
        },
        ...(alertVehicle ? { vehicle: this.vehicleRef(alertVehicle) } : {}),
      };
    }

    return this.activityItem(entry, this.actionLabel(entry.action), null);
  }

  private snapshotActivity(
    jobs: DispatchJob[],
    vehicles: OverviewVehicle[],
    drivers: OverviewDriver[],
  ): ActivityItem[] {
    const now = new Date().toISOString();
    const jobItems = [...jobs]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((job) => ({
        id: `job-${job.id}`,
        action: `status.${job.status}`,
        entityType: "job",
        entityId: job.id,
        summary: `Job ${this.statusLabel(job.status)}`,
        occurredAt: job.updatedAt || job.createdAt,
        title: `Job ${this.statusLabel(job.status)}`,
        description: this.route(job.pickupAddress, job.dropoffAddress),
      }));
    // Stamped with when the vehicle was registered, so the title says that rather than claiming a status change.
    const vehicleItems = [...vehicles]
      .sort((a, b) => Date.parse(b.createdAt ?? now) - Date.parse(a.createdAt ?? now))
      .map((vehicle) => ({
        id: `vehicle-${vehicle.id}`,
        action: "vehicle.created",
        entityType: "vehicle",
        entityId: vehicle.id,
        summary: `${vehicle.plateNumber} added`,
        occurredAt: vehicle.createdAt ?? now,
        title: `${vehicle.plateNumber} added`,
        description: [vehicle.make, vehicle.model].filter(Boolean).join(" ") || null,
        vehicle: this.vehicleRef(vehicle),
      }));
    const driverItems = [...drivers]
      .sort((a, b) => Date.parse(b.updatedAt ?? now) - Date.parse(a.updatedAt ?? now))
      .map((driver) => ({
        id: `driver-${driver.id}`,
        action: `driver.status.${driver.status}`,
        entityType: "driver",
        entityId: driver.id,
        summary: `${driver.name} is ${this.statusLabel(driver.status)}`,
        occurredAt: driver.updatedAt ?? driver.createdAt ?? now,
        title: `${driver.name} is ${this.statusLabel(driver.status)}`,
        description: driver.phone ?? "Driver account",
      }));

    return [...jobItems, ...vehicleItems, ...driverItems];
  }

  private activityItem(entry: OverviewAuditEntry, title: string, description: string | null): ActivityItem {
    return {
      id: entry.id,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      summary: title,
      occurredAt: entry.occurredAt,
      title,
      description,
    };
  }

  private vehicleLabel(vehicle: OverviewVehicle): string {
    return [vehicle.make, vehicle.model, vehicle.plateNumber].filter(Boolean).join(" ");
  }

  private vehicleRef(vehicle: OverviewVehicle) {
    return { id: vehicle.id, label: this.vehicleLabel(vehicle), plateNumber: vehicle.plateNumber };
  }

  private alertActionPrefix(action: string): string | null {
    if (action === "alert.acknowledged") return "Acknowledged";
    if (action === "alert.resolved") return "Resolved";
    return null;
  }

  private entryStatus(entry: OverviewAuditEntry): string | null {
    for (const key of ["newStatus", "status"]) {
      const value = entry.metadata?.[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    if (entry.action.startsWith("status.changed.")) {
      return entry.action.slice("status.changed.".length) || null;
    }
    return null;
  }

  private statusLabel(status: string): string {
    return status.replace(/[_-]+/g, " ").trim().toLowerCase() || "updated";
  }

  private actionLabel(action: string): string {
    const last = action.split(".").filter(Boolean).pop() ?? action;
    return this.statusLabel(last).replace(/^\w/, (letter) => letter.toUpperCase());
  }

  private route(pickup: string | null, dropoff: string | null): string | null {
    const from = this.place(pickup);
    const to = this.place(dropoff);
    if (from && to) return `${from} → ${to}`;
    return from ?? to ?? null;
  }

  private place(address: string | null): string | null {
    return address?.split(",")[0]?.trim() || null;
  }

  private recentAlerts(alerts: Awaited<ReturnType<AlertRepository["findAll"]>>) {
    const thresholdMs = this.config.overview.alertThresholdHours * 60 * 60 * 1000;
    const cutoff = Date.now() - thresholdMs;

    const recent = alerts
      .filter((alert) => alert.triggeredAt.getTime() >= cutoff)
      .sort((a, b) => b.triggeredAt.getTime() - a.triggeredAt.getTime());

    return {
      total: recent.length,
      thresholdHours: this.config.overview.alertThresholdHours,
      items: recent.slice(0, LIST_LIMIT).map((alert) => ({
        id: alert.id,
        type: alert.type,
        severity: alert.severity,
        status: alert.status,
        details: alert.details,
        vehicleId: alert.vehicleId,
        triggeredAt: alert.triggeredAt.toISOString(),
      })),
    };
  }

  /**
   * In-use versus idle per region. A vehicle's region comes from its last
   * Traccar fix; one that has not reported inside the freshness window is
   * counted as idle rather than placed on a stale position.
   */
  private fleetUtilization(
    vehicles: Awaited<ReturnType<VehicleRepository["findAll"]>>,
    positions: VehiclePosition[],
    lastSeen: Map<string, string>,
  ) {
    const freshnessMs = this.config.overview.positionFreshnessMinutes * 60 * 1000;
    const cutoff = Date.now() - freshnessMs;

    const positionByVehicle = new Map<string, VehiclePosition>();
    for (const position of positions) positionByVehicle.set(position.vehicleId, position);

    const byRegion = new Map<string, { region: string; inUse: number; idle: number }>();
    for (const vehicle of vehicles) {
      const position = positionByVehicle.get(vehicle.id);
      const fresh = position !== undefined
        && (Date.parse(position.recordedAt) >= cutoff || Date.parse(lastSeen.get(vehicle.id) ?? "") >= cutoff);
      const region = fresh ? regionForPosition(position.latitude, position.longitude) : "Unknown";
      const inUse = fresh && ACTIVE_VEHICLE_STATUSES.has(vehicle.status);

      const bucket = byRegion.get(region) ?? { region, inUse: 0, idle: 0 };
      if (inUse) bucket.inUse += 1;
      else bucket.idle += 1;
      byRegion.set(region, bucket);
    }

    return [...byRegion.values()]
      .map((bucket) => {
        const total = bucket.inUse + bucket.idle;
        return {
          ...bucket,
          total,
          utilizationPercent: total === 0 ? 0 : Math.round((bucket.inUse / total) * 100),
        };
      })
      .sort((a, b) => b.total - a.total || a.region.localeCompare(b.region));
  }
}

const ZONE_VERBS: Record<string, string> = {
  geofence_entry: "entered",
  geofence_exit: "left",
  geofence_dwell: "stayed too long in",
};

const VIOLATION_VERBS: Record<string, string> = {
  harsh_braking: "braked harshly",
  harsh_acceleration: "accelerated harshly",
  harsh_cornering: "cornered harshly",
  restricted_hours: "was driven in restricted hours",
};

function detailText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function detailSpeed(value: unknown): string | null {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? `${Math.round(n)} km/h` : null;
}

/** What an alert says happened, worded like the notification bell. */
export function alertActivityText(
  alert: Pick<Alert, "type" | "details">,
  vehicleLabel: string | null,
): { title: string; description: string | null } {
  const d = alert.details ?? {};
  const vehicle = vehicleLabel || "A vehicle";
  const zone = detailText(d["zoneName"]) ?? detailText(d["zone_name"]) ?? detailText(d["geofence_name"]);

  if (alert.type === "violation") {
    const rule = detailText(d["rule_name"]);
    const recorded = detailText(d["recorded_value"]);
    const limit = detailText(d["threshold"]);
    const kind = detailText(d["violation_type"]) ?? "";
    const title = kind === "overspeeding"
      ? `${vehicle} was speeding${recorded ? ` at ${recorded}` : ""}`
      : VIOLATION_VERBS[kind]
        ? `${vehicle} ${VIOLATION_VERBS[kind]}`
        : `${vehicle} broke ${rule ?? "a violation rule"}${recorded ? ` (${recorded})` : ""}`;
    return { title, description: rule ? `Rule "${rule}"${limit ? ` · limit ${limit}` : ""}` : null };
  }
  if (alert.type === "geofence_speeding" || alert.type === "road_speeding") {
    const at = detailSpeed(d["speedKph"]);
    const road = detailText(d["roadName"]);
    const where = alert.type === "geofence_speeding" ? ` in ${zone ?? "a zone"}` : road ? ` on ${road}` : "";
    const limit = detailSpeed(d["limitKph"]);
    return { title: `${vehicle} was speeding${at ? ` at ${at}` : ""}${where}`, description: limit ? `Limit ${limit}` : null };
  }
  if (ZONE_VERBS[alert.type]) {
    return { title: `${vehicle} ${ZONE_VERBS[alert.type]} ${zone ?? "a zone"}`, description: zone ? `Zone ${zone}` : null };
  }
  if (alert.type === "route_deviation") return { title: `${vehicle} is off its route`, description: null };
  if (alert.type === "tracker_offline") return { title: `${vehicle} stopped reporting`, description: "Nothing received from its tracker" };
  if (alert.type === "vehicle_document_expired") {
    const name = detailText(d["document_name"]) ?? detailText(d["document_type"]);
    return { title: name ? `${vehicle}: ${name} expired` : `${vehicle}: a vehicle document expired`, description: null };
  }
  const message = detailText(d["message"]);
  const words = alert.type.replace(/[_.]+/g, " ").trim();
  const kind = words ? words.charAt(0).toUpperCase() + words.slice(1) : "Alert";
  if (message) return { title: `${vehicle}: ${message}`, description: null };
  return { title: vehicleLabel ? `${kind} on ${vehicleLabel}` : kind, description: null };
}
