import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { REDIS_CLIENT } from "@shared/rbac";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import {
  DISPATCH_JOBS_READER,
  type DispatchJobsReader,
} from "./contexts/fleet/dispatch/domain/ports/dispatch-jobs-reader.port";
import {
  VEHICLE_POSITIONS_READER,
  type VehiclePositionsReader,
} from "./contexts/fleet/reports/domain/ports/vehicle-positions-reader.port";
import { ACTIVE_JOBS_FILTER, activeJobByVehicle } from "./contexts/fleet/tracking/domain/active-jobs";
import type { DispatchJob } from "./contexts/fleet/dispatch/domain/ports/dispatch-jobs-reader.port";
import {
  countLiveStatuses,
  liveCountsEqual,
  liveStatusFor,
  type LiveStatusCounts,
  type LiveVehicleStatus,
} from "./contexts/fleet/tracking/domain/live-status";
import { errorMessage, orFallback } from "@shared/errors";
import { DEVICE_REPOSITORY, type DeviceRepository } from "./contexts/fleet/devices/domain/repositories/device.repository";
import { trackerContactByVehicle } from "./contexts/fleet/tracking/application/live-tracking.use-case";

const ACTIVE_JOBS_REFRESH_MS = 30_000;
const PUBLISHER_LEASE_KEY = "fleet:live-counts-publisher";
/** Extends the lease only for the pod that holds it. */
const RENEW_IF_MINE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

type LeaseRedis = {
  set(key: string, value: string, mode: "PX", ttlMs: number, flag: "NX"): Promise<unknown>;
  eval(script: string, keys: number, ...args: Array<string | number>): Promise<unknown>;
};

type TrackedVehicle = {
  tenantId: string;
  lastFixAt: string | null;
  speedKph: number | null;
  hasActiveJob: boolean;
  lastSeenAt: string | null;
  status: LiveVehicleStatus;
  /** Set for a vehicle an owner operator holds inside someone else's organisation. */
  ownerOperatorId: string | null;
};

/**
 * Keeps the bottom status bar honest.
 *
 * The counts are computed here rather than in the browser so the bar and the
 * vehicle list cannot disagree, and published only when the tally actually
 * changes — a fleet reporting every five seconds changes position constantly
 * and changes bucket rarely.
 *
 * A vehicle going offline is the case that needs the sweep: nothing arrives to
 * trigger the check when a device stops reporting, which is exactly when the
 * bar most needs to move.
 */
@Injectable()
export class LiveTrackingCountsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(LiveTrackingCountsService.name);
  /** Tenant id, then vehicle id, so a fix rechecks only its own tenant. */
  private readonly vehicles = new Map<string, Map<string, TrackedVehicle>>();
  private readonly published = new Map<string, LiveStatusCounts>();
  private readonly publishedForOwner = new Map<string, LiveStatusCounts>();
  private readonly jobsRefreshedAt = new Map<string, number>();
  private readonly jobsRefreshing = new Set<string>();
  /** Tenants whose registered vehicles are loaded; counts are not published before, or they would cover only vehicles heard since a restart. */
  private readonly seeded = new Set<string>();
  /** The job last published per vehicle, keyed tenant:vehicle; absent means none. */
  private readonly publishedJobs = new Map<string, string>();
  private sweep: NodeJS.Timeout | null = null;
  /**
   * Every pod hears every fix and keeps the same counts, so only the pod
   * holding the Redis lease publishes them. Without Redis every pod publishes:
   * a repeated update is harmless, a bar that stops moving is not.
   */
  private publisher = true;
  private readonly podId = randomUUID();

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(DISPATCH_JOBS_READER) private readonly dispatchJobs: DispatchJobsReader,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleList: VehicleRepository,
    @Inject(VEHICLE_POSITIONS_READER) private readonly positions: VehiclePositionsReader,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: LeaseRedis | null,
    @Optional() @Inject(DEVICE_REPOSITORY) private readonly devices?: DeviceRepository,
  ) {}

  onApplicationBootstrap(): void {
    const interval = this.config.liveTracking.sweepIntervalSeconds * 1000;
    void this.claimPublisher();
    this.sweep = setInterval(() => void this.claimPublisher().then(() => this.recheckAll()), interval);
    // Never hold the process open for a counter refresh.
    this.sweep.unref?.();
  }

  /** Renews this pod's lease, or takes it when free. Exposed for tests. */
  async claimPublisher(): Promise<boolean> {
    if (!this.redis) return (this.publisher = true);
    const ttlMs = Math.max(this.config.liveTracking.sweepIntervalSeconds * 3000, 15_000);
    const redis = this.redis;
    this.publisher = await orFallback(async () => {
      const renewed = Number(await redis.eval(RENEW_IF_MINE, 1, PUBLISHER_LEASE_KEY, this.podId, ttlMs)) === 1;
      const taken = renewed || (await redis.set(PUBLISHER_LEASE_KEY, this.podId, "PX", ttlMs, "NX")) === "OK";
      if (taken && !this.publisher) this.forgetPublished();
      return taken;
    }, true, (error) => this.logger.warn(`tracking_counts_lease_failed:${errorMessage(error)}`));
    return this.publisher;
  }

  /** A pod taking over republishes the current state rather than trusting what it never sent. */
  private forgetPublished(): void {
    this.published.clear();
    this.publishedForOwner.clear();
    this.publishedJobs.clear();
  }

  onApplicationShutdown(): void {
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
  }

  record(input: {
    tenantId: string;
    vehicleId: string;
    fixedAt: string;
    speedKph: number | null;
  }): void {
    const tenantVehicles = this.vehiclesOf(input.tenantId);
    const current = tenantVehicles.get(input.vehicleId);

    tenantVehicles.set(input.vehicleId, {
      tenantId: input.tenantId,
      lastFixAt: input.fixedAt,
      speedKph: input.speedKph,
      // Job assignment is not carried on a position. It is refreshed by
      // setActiveJobs and otherwise held, so a fix does not silently move a
      // working vehicle out of "in progress".
      hasActiveJob: current?.hasActiveJob ?? false,
      lastSeenAt: current?.lastSeenAt ?? null,
      status: current?.status ?? "offline",
      ownerOperatorId: current?.ownerOperatorId ?? null,
    });

    if (this.seeded.has(input.tenantId)) this.recheckTenant(input.tenantId);
    void this.refreshActiveJobs(input.tenantId);
  }

  /** A tracker checked in without a fix: it is connected, so its vehicle is not offline. */
  seen(input: { tenantId: string; vehicleId: string; seenAt: string }): void {
    const tracked = this.vehicles.get(input.tenantId)?.get(input.vehicleId);
    if (!tracked) {
      void this.refreshActiveJobs(input.tenantId);
      return;
    }
    if (tracked.lastSeenAt && Date.parse(tracked.lastSeenAt) >= Date.parse(input.seenAt)) return;
    tracked.lastSeenAt = input.seenAt;
    if (this.seeded.has(input.tenantId)) this.recheckTenant(input.tenantId);
  }

  /**
   * Pulls the tenant's real jobs from dispatch, at most every 30 seconds, so
   * vehicles on a job count as in progress instead of always reading zero.
   */
  async refreshActiveJobs(tenantId: string): Promise<void> {
    const last = this.jobsRefreshedAt.get(tenantId) ?? 0;
    if (this.jobsRefreshing.has(tenantId) || Date.now() - last < ACTIVE_JOBS_REFRESH_MS) return;
    this.jobsRefreshing.add(tenantId);
    await this.seedVehicles(tenantId);
    await orFallback(async () => {
      const jobs = activeJobByVehicle(await this.dispatchJobs.listJobs(tenantId, ACTIVE_JOBS_FILTER));
      this.jobsRefreshedAt.set(tenantId, Date.now());
      this.setActiveJobs(tenantId, new Set(jobs.keys()));
      this.publishJobChanges(tenantId, jobs);
    }, undefined, (error) => this.logger.warn(`tracking_counts_jobs_refresh_failed:${tenantId}:${errorMessage(error)}`));
    this.jobsRefreshing.delete(tenantId);
  }

  /**
   * Adds the tenant's registered vehicles it has not heard from since starting,
   * from their latest stored positions so a restart does not read as offline,
   * and drops never-reported ones that no longer exist.
   */
  private async seedVehicles(tenantId: string): Promise<void> {
    await orFallback(async () => {
      const registered = await this.vehicleList.listIdsAndOwnersByTenant(tenantId);
      const ids = new Set(registered.map((vehicle) => vehicle.id));
      const tenantVehicles = this.vehiclesOf(tenantId);
      const unseen = [...ids].filter((id) => !tenantVehicles.has(id));
      if (unseen.length > 0) await this.seedUnseen(tenantId, unseen);
      for (const id of tenantVehicles.keys()) {
        if (!ids.has(id)) tenantVehicles.delete(id);
      }
      if (tenantVehicles.size === 0) this.vehicles.delete(tenantId);
      for (const vehicle of registered) {
        const tracked = tenantVehicles.get(vehicle.id);
        if (tracked) tracked.ownerOperatorId = vehicle.ownerOperatorId;
      }
      this.seeded.add(tenantId);
    }, undefined, (error) => this.logger.warn(`tracking_counts_vehicles_seed_failed:${tenantId}:${errorMessage(error)}`));
  }

  private async seedUnseen(tenantId: string, ids: string[]): Promise<void> {
    const [latest, lastSeen] = await Promise.all([
      this.positions.listLatestPositions(tenantId),
      this.devices ? trackerContactByVehicle(this.devices, tenantId).catch(() => new Map<string, string>()) : new Map<string, string>(),
    ]);
    const byVehicle = new Map(latest.map((position) => [String(position.vehicleId), position]));
    const tenantVehicles = this.vehiclesOf(tenantId);
    for (const id of ids) {
      const position = byVehicle.get(id);
      const fixedAt = position && Number.isNaN(Date.parse(position.recordedAt)) ? null : (position?.recordedAt ?? null);
      tenantVehicles.set(id, {
        tenantId,
        lastFixAt: fixedAt,
        speedKph: fixedAt && typeof position?.speedKph === "number" ? position.speedKph : null,
        hasActiveJob: false,
        lastSeenAt: lastSeen.get(id) ?? null,
        status: "offline",
        ownerOperatorId: null,
      });
    }
  }

  /**
   * Tells open maps which vehicles started or finished a job, so a marker's
   * "in progress" and job card move with the status bar instead of staying as
   * the first snapshot drew them.
   */
  private publishJobChanges(tenantId: string, jobs: Map<string, DispatchJob>): void {
    if (!this.publisher) return;
    const prefix = `${tenantId}:`;
    const changed: Array<{ vehicleId: string; job: DispatchJob | null }> = [];
    for (const [vehicleId, job] of jobs) {
      const key = this.keyFor(tenantId, vehicleId);
      const signature = `${job.id}:${job.status}`;
      if (this.publishedJobs.get(key) === signature) continue;
      this.publishedJobs.set(key, signature);
      changed.push({ vehicleId, job });
    }
    for (const key of [...this.publishedJobs.keys()]) {
      if (!key.startsWith(prefix) || jobs.has(key.slice(prefix.length))) continue;
      this.publishedJobs.delete(key);
      changed.push({ vehicleId: key.slice(prefix.length), job: null });
    }
    for (const { vehicleId, job } of changed) {
      void this.publishEvent(`tm.${tenantId}.tracking.vehicle_jobs`, "tracking.vehicle_jobs", tenantId, {
        vehicle_id: vehicleId,
        job: job
          ? {
              id: job.id,
              reference: job.reference,
              status: job.status,
              pickupAddress: job.pickupAddress,
              dropoffAddress: job.dropoffAddress,
              deadline: job.deadline,
            }
          : null,
      });
    }
  }

  /** Called when dispatch job assignments are refreshed for a tenant. */
  setActiveJobs(tenantId: string, vehicleIdsOnJobs: Set<string>): void {
    for (const [vehicleId, tracked] of this.vehicles.get(tenantId) ?? []) {
      tracked.hasActiveJob = vehicleIdsOnJobs.has(vehicleId);
    }
    if (this.seeded.has(tenantId)) this.recheckTenant(tenantId);
  }

  countsFor(tenantId: string): LiveStatusCounts {
    return countLiveStatuses(this.statusesFor(tenantId));
  }

  private recheckAll(): void {
    for (const tenantId of this.vehicles.keys()) {
      if (this.seeded.has(tenantId)) this.recheckTenant(tenantId);
      void this.refreshActiveJobs(tenantId);
    }
  }

  private recheckTenant(tenantId: string): void {
    const counts = this.countsFor(tenantId);
    if (!this.publisher) return;
    this.recheckOwners(tenantId);
    const previous = this.published.get(tenantId);
    if (previous && liveCountsEqual(previous, counts)) return;

    this.published.set(tenantId, counts);
    void this.publish(tenantId, counts);
  }

  /** An owner operator limited to their own vehicles gets the status bar for those alone. */
  private recheckOwners(tenantId: string): void {
    const byOwner = new Map<string, LiveVehicleStatus[]>();
    for (const tracked of this.vehicles.get(tenantId)?.values() ?? []) {
      if (!tracked.ownerOperatorId) continue;
      byOwner.set(tracked.ownerOperatorId, [...(byOwner.get(tracked.ownerOperatorId) ?? []), tracked.status]);
    }
    for (const [ownerOperatorId, statuses] of byOwner) {
      const counts = countLiveStatuses(statuses);
      const key = `${tenantId}:${ownerOperatorId}`;
      const previous = this.publishedForOwner.get(key);
      if (previous && liveCountsEqual(previous, counts)) continue;
      this.publishedForOwner.set(key, counts);
      void this.publishEvent(`tm.${tenantId}.tracking.owner_counts`, "tracking.owner_counts", tenantId, {
        owner_operator_id: ownerOperatorId,
        counts,
      });
    }
  }

  private statusesFor(tenantId: string): LiveVehicleStatus[] {
    const offlineAfterMs = this.config.liveTracking.offlineAfterMinutes * 60 * 1000;
    const now = Date.now();

    return [...(this.vehicles.get(tenantId)?.values() ?? [])]
      .map((tracked) => {
        tracked.status = liveStatusFor(tracked, offlineAfterMs, now);
        return tracked.status;
      });
  }

  private async publish(tenantId: string, counts: LiveStatusCounts): Promise<void> {
    await this.publishEvent(`tm.${tenantId}.tracking.counts`, "tracking.counts", tenantId, counts);
  }

  private async publishEvent(subject: string, type: string, tenantId: string, data: unknown): Promise<void> {
    // A missed counter refresh is not worth failing ingest over; the next
    // change republishes, and the snapshot endpoint is authoritative anyway.
    await orFallback(async () => {
      await this.bus.publish(subject, {
        id: randomUUID(),
        type,
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: tenantId,
        data: data as Record<string, unknown>,
      });
    }, undefined, (error) => this.logger.warn(`tracking_counts_publish_failed:${tenantId}:${errorMessage(error)}`));
  }

  private vehiclesOf(tenantId: string): Map<string, TrackedVehicle> {
    let tenantVehicles = this.vehicles.get(tenantId);
    if (!tenantVehicles) this.vehicles.set(tenantId, (tenantVehicles = new Map()));
    return tenantVehicles;
  }

  private keyFor(tenantId: string, vehicleId: string): string {
    return `${tenantId}:${vehicleId}`;
  }
}
