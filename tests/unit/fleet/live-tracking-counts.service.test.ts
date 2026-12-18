import { describe, expect, it, vi } from "vitest";
import { LiveTrackingCountsService } from "../../../apps/fleet/src/live-tracking-counts.service";
import type { VehicleRepository } from "../../../apps/fleet/src/contexts/fleet/vehicles/domain/repositories/vehicle.repository";

const job = (vehicleId: string, status: string) => ({
  id: `job-${vehicleId}`,
  reference: "J1",
  status,
  assignedVehicleId: vehicleId,
  assignedDriverId: null,
  amountNgn: 0,
  createdAt: "2026-02-02T10:00:00Z",
  updatedAt: "2026-02-02T10:00:00Z",
  pickupAddress: null,
  dropoffAddress: null,
  deadline: null,
  punctuality: null,
});

function build(jobs: unknown[] | Error, registered: string[] = ["v1", "v2"], latest: unknown[] | Error = [], owners: Record<string, string> = {}, redis?: unknown) {
  const published: Array<Record<string, number>> = [];
  const ownerCounts: Array<{ subject: string; data: unknown }> = [];
  const vehicleJobs: unknown[] = [];
  const bus = {
    publish: vi.fn(async (subject: string, envelope: { data: Record<string, number> }) => {
      if (subject.endsWith(".tracking.owner_counts")) ownerCounts.push({ subject, data: envelope.data });
      else if (subject.endsWith(".tracking.vehicle_jobs")) vehicleJobs.push(envelope.data);
      else published.push(envelope.data);
    }),
  };
  const config = { liveTracking: { sweepIntervalSeconds: 60, offlineAfterMinutes: 15 } };
  const dispatch = { listJobs: vi.fn(async () => { if (jobs instanceof Error) throw jobs; return jobs; }) };
  const vehicleList = {
    listIdsAndOwnersByTenant: vi.fn<VehicleRepository["listIdsAndOwnersByTenant"]>(async () => registered.map((id) => ({ id, ownerOperatorId: owners[id] ?? null }))),
  };
  const positions = { listLatestPositions: vi.fn(async () => { if (latest instanceof Error) throw latest; return latest; }) };
  const service = new LiveTrackingCountsService(bus as never, config as never, dispatch as never, vehicleList as never, positions as never, redis as never);
  return { service, published, ownerCounts, vehicleJobs, dispatch, vehicleList, positions };
}

const fix = (vehicleId: string) => ({ tenantId: "t1", vehicleId, fixedAt: new Date().toISOString(), speedKph: 0 });

describe("LiveTrackingCountsService in-progress count", () => {
  it("counts vehicles on a real dispatch job as in progress", async () => {
    const { service, published } = build([job("v1", "en-route"), job("v2", "delivered")]);
    service.record(fix("v1"));
    service.record(fix("v2"));
    await vi.waitFor(() => expect(service.countsFor("t1").in_progress).toBe(1));
    expect(service.countsFor("t1")).toEqual({ active: 0, in_progress: 1, idle: 1, offline: 0 });
    expect(published.at(-1)?.in_progress).toBe(1);
  });

  it("counts registered vehicles that never reported as offline", async () => {
    const { service } = build([], ["v1", "v2", "v3"]);
    service.record(fix("v1"));
    await vi.waitFor(() => expect(service.countsFor("t1").offline).toBe(2));
    expect(service.countsFor("t1")).toEqual({ active: 0, in_progress: 0, idle: 1, offline: 2 });
  });

  it("seeds unseen vehicles from their latest stored position instead of offline", async () => {
    const recent = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const latest = [
      { vehicleId: "v1", latitude: 1, longitude: 2, speedKph: 40, recordedAt: recent },
      { vehicleId: "v2", latitude: 1, longitude: 2, speedKph: 0, recordedAt: stale },
      { vehicleId: "v3", latitude: 1, longitude: 2, speedKph: 0, recordedAt: "not-a-date" },
    ];
    const { service } = build([], ["v1", "v2", "v3", "v4", "v9"], latest);
    service.record(fix("v9"));
    await vi.waitFor(() => expect(service.countsFor("t1").offline).toBe(3));
    expect(service.countsFor("t1")).toEqual({ active: 1, in_progress: 0, idle: 1, offline: 3 });
  });

  it("keeps a vehicle whose tracker checks in without a fix out of offline", async () => {
    const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { service } = build([], ["v1", "v2"], [{ vehicleId: "v2", latitude: 1, longitude: 2, speedKph: 0, recordedAt: stale }]);
    service.record(fix("v1"));
    await vi.waitFor(() => expect(service.countsFor("t1").offline).toBe(1));
    service.seen({ tenantId: "t1", vehicleId: "v2", seenAt: new Date().toISOString() });
    expect(service.countsFor("t1")).toEqual({ active: 0, in_progress: 0, idle: 2, offline: 0 });
  });

  it("retries seeding next cycle when positions are unreachable instead of seeding offline", async () => {
    const { service, positions } = build([], ["v1", "v2"], new Error("tracking down"));
    service.record(fix("v1"));
    await vi.waitFor(() => expect(positions.listLatestPositions).toHaveBeenCalled());
    expect(service.countsFor("t1")).toEqual({ active: 0, in_progress: 0, idle: 1, offline: 0 });
  });

  it("keeps counting without jobs when dispatch is unreachable", async () => {
    const { service, dispatch } = build(new Error("dispatch down"), ["v1"]);
    service.record(fix("v1"));
    await vi.waitFor(() => expect(dispatch.listJobs).toHaveBeenCalled());
    expect(service.countsFor("t1")).toEqual({ active: 0, in_progress: 0, idle: 1, offline: 0 });
  });

  it("asks dispatch at most once per refresh window", async () => {
    const { service, dispatch } = build([]);
    service.record(fix("v1"));
    service.record(fix("v2"));
    service.record(fix("v1"));
    await vi.waitFor(() => expect(dispatch.listJobs).toHaveBeenCalledTimes(1));
    expect(dispatch.listJobs).toHaveBeenCalledTimes(1);
  });
});

describe("LiveTrackingCountsService after a restart", () => {
  it("publishes no counts until the tenant's vehicles are loaded, and drops deleted ones that once reported", async () => {
    const { service, published, vehicleList } = build([], ["v1"]);
    let release!: () => void;
    vehicleList.listIdsAndOwnersByTenant.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve([{ id: "v1", ownerOperatorId: null }]))),
    );
    service.record(fix("v1"));
    service.record(fix("gone"));
    expect(published).toEqual([]);

    release();
    await vi.waitFor(() => expect(published.length).toBeGreaterThan(0));
    expect(published.at(-1)).toEqual({ active: 0, in_progress: 0, idle: 1, offline: 0 });
  });

  it("tells the map when a vehicle's job starts", async () => {
    const { service, vehicleJobs } = build([job("v1", "en-route")]);
    service.record(fix("v1"));
    await vi.waitFor(() => expect(vehicleJobs).toHaveLength(1));
    expect(vehicleJobs[0]).toMatchObject({ vehicle_id: "v1", job: { id: "job-v1", status: "en-route" } });
  });
});

describe("LiveTrackingCountsService per-owner counts", () => {
  it("publishes an owner operator's own counts apart from the tenant's", async () => {
    const { service, ownerCounts } = build([], ["v1", "v2"], [], { v1: "op-1" });
    service.record(fix("v1"));
    await vi.waitFor(() => expect(ownerCounts.length).toBeGreaterThan(0));
    service.record(fix("v2"));

    const last = ownerCounts.at(-1)!;
    expect(last.subject).toBe("tm.t1.tracking.owner_counts");
    expect(last.data).toEqual({ owner_operator_id: "op-1", counts: { active: 0, in_progress: 0, idle: 1, offline: 0 } });
  });
});

function sharedLease() {
  const store = new Map<string, string>();
  return {
    set: vi.fn(async (key: string, value: string) => (store.has(key) ? null : (store.set(key, value), "OK"))),
    eval: vi.fn(async (_script: string, _keys: number, key: string, value: string) => (store.get(key) === value ? 1 : 0)),
    drop: (key: string) => store.delete(key),
  };
}

describe("LiveTrackingCountsService publisher lease", () => {
  it("publishes from one pod only when they share the lease", async () => {
    const redis = sharedLease();
    const first = build([], ["v1"], [], {}, redis);
    const second = build([], ["v1"], [], {}, redis);
    expect(await first.service.claimPublisher()).toBe(true);
    expect(await second.service.claimPublisher()).toBe(false);
    first.service.record(fix("v1"));
    second.service.record(fix("v1"));
    await vi.waitFor(() => expect(first.published.length).toBeGreaterThan(0));
    expect(second.published).toHaveLength(0);
  });

  it("lets another pod take over and republish when the lease lapses", async () => {
    const redis = sharedLease();
    const first = build([], ["v1"], [], {}, redis);
    const second = build([], ["v1"], [], {}, redis);
    await first.service.claimPublisher();
    await second.service.claimPublisher();
    second.service.record(fix("v1"));
    await vi.waitFor(() => expect(second.service.countsFor("t1").idle).toBe(1));
    redis.drop("fleet:live-counts-publisher");
    expect(await second.service.claimPublisher()).toBe(true);
    second.service.record(fix("v1"));
    await vi.waitFor(() => expect(second.published.at(-1)?.idle).toBe(1));
  });

  it("keeps publishing when Redis fails", async () => {
    const redis = { set: vi.fn(async () => { throw new Error("redis down"); }), eval: vi.fn(async () => { throw new Error("redis down"); }) };
    const { service, published } = build([], ["v1"], [], {}, redis);
    expect(await service.claimPublisher()).toBe(true);
    service.record(fix("v1"));
    await vi.waitFor(() => expect(published.length).toBeGreaterThan(0));
  });
});
