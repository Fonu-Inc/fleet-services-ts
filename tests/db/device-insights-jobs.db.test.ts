import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MikroORM } from "@mikro-orm/postgresql";
import { countAlarms, DeviceInsightsDigestService } from "../../apps/fleet/src/device-insights-digest.service";
import { MikroViolationsRepository } from "../../apps/fleet/src/violations.repository";
import { localHourToUtc, shiftDay } from "../../apps/fleet/src/device-insights.domain";
import { getFleetOrm } from "../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import { dbEnabled, getConfig, getOrm } from "./helper";

type Row = Record<string, unknown>;
const FLEET_DB = "truckmoov_fleet_insight_jobs_test";

describe("local send time", () => {
  it("is 20:00 Lagos as 19:00 UTC", () => {
    expect(localHourToUtc("2026-12-16", 20, "Africa/Lagos").toISOString()).toBe("2026-12-16T19:00:00.000Z");
  });
  it("crosses month ends", () => {
    expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe.skipIf(!dbEnabled)("device insights stored jobs", () => {
  let fleet: MikroORM;
  let service: DeviceInsightsDigestService;
  const published: string[] = [];
  let contextUp = true;
  let pushFails = false;
  let violations: MikroViolationsRepository;
  const query = (sql: string, params: unknown[] = []) => fleet.em.getConnection().execute(sql, params) as Promise<Row[]>;

  beforeAll(async () => {
    const admin = await getOrm();
    const exists = await admin.em.getConnection().execute(`select 1 from pg_database where datname = ?`, [FLEET_DB]);
    if (exists.length === 0) await admin.em.getConnection().execute(`create database ${FLEET_DB}`);
    const db = { ...getConfig(), dbName: FLEET_DB };
    fleet = (await getFleetOrm(db)) as unknown as MikroORM;
    violations = new MikroViolationsRepository({ db } as never);
    const config = { db, persistence: { backend: "mikro-orm" }, fleet: { deviceOnlineThresholdSeconds: 600 }, app: { tenantAppUrl: "https://app.test" } };
    service = new DeviceInsightsDigestService(
      config as never,
      {
        publish: async (subject: string, _envelope: unknown, options?: { requireAck: boolean }) => {
          if (!options?.requireAck) throw new Error("digest push must be acknowledged");
          if (pushFails) throw new Error("nats down");
          published.push(subject);
        },
      } as never,
      { send: async () => undefined } as never,
      { recipients: async () => [] } as never,
      { read: async () => (contextUp ? { timezone: "Africa/Lagos", carrierBlocked: [] } : null) } as never,
      { read: async () => [] } as never,
      { powerAndFix: async () => ({ externalPower: true, gpsFix: false }) } as never,
      violations,
    );
  });

  afterAll(async () => {
    await fleet?.close();
  });

  const addTenant = async () => {
    const tenantId = randomUUID();
    const vehicleId = randomUUID();
    await query(`insert into fleet_vehicles (id, plate_number, model, tenant_id, status) values (?, ?, 'Actros', ?, 'active')`, [vehicleId, vehicleId.slice(0, 8), tenantId]);
    await query(
      `insert into fleet_devices (id, imei, manufacturer, model, firmware_version, tenant_id, status, lifecycle_status, vehicle_id)
       values (?, ?, 'Concox', 'TK003', '1', ?, 'active', 'assigned', ?)`,
      [randomUUID(), String(Math.floor(Math.random() * 1e15)).padStart(15, "1"), tenantId, vehicleId],
    );
    return { tenantId, vehicleId };
  };
  const jobs = (tenantId: string) => query(`select day::text as day, status, run_at from fleet_device_insight_jobs where tenant_id = ? order by day`, [tenantId]);

  it("stores yesterday, today and tomorrow at 20:00 local and sends only what is due", async () => {
    const { tenantId } = await addTenant();
    await service.run(new Date("2026-12-16T12:00:00Z"));
    const stored = await jobs(tenantId);
    expect(stored.map((j) => j.day)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
    expect(new Date(stored[1].run_at as string).toISOString()).toBe("2026-12-16T19:00:00.000Z");
    expect(stored.map((j) => j.status)).toEqual(["done", "pending", "pending"]);
  });

  it("sends the day before when it first runs after local midnight", async () => {
    const { tenantId } = await addTenant();
    published.length = 0;
    await service.run(new Date("2026-12-16T23:30:00Z"));
    const stored = await jobs(tenantId);
    expect(stored.find((j) => j.day === "2026-12-16")?.status).toBe("done");
    expect(published.filter((s) => s === `tm.${tenantId}.device.insights.ready`)).toHaveLength(1);
    await service.run(new Date("2026-12-16T23:31:00Z"));
    expect(published.filter((s) => s === `tm.${tenantId}.device.insights.ready`)).toHaveLength(1);
  });

  it("retries a failed send instead of dropping it", async () => {
    const { tenantId } = await addTenant();
    pushFails = true;
    await service.run(new Date("2026-12-16T19:01:00Z"));
    expect((await jobs(tenantId)).find((j) => j.day === "2026-12-16")?.status).toBe("pending");
    pushFails = false;
    published.length = 0;
    await service.run(new Date("2026-12-16T19:07:00Z"));
    expect((await jobs(tenantId)).find((j) => j.day === "2026-12-16")?.status).toBe("done");
    expect(published).toContain(`tm.${tenantId}.device.insights.ready`);
  });

  it("schedules once auth answers again", async () => {
    contextUp = false;
    const { tenantId } = await addTenant();
    await service.run(new Date("2026-12-16T19:05:00Z"));
    expect(await jobs(tenantId)).toHaveLength(0);
    contextUp = true;
    await service.run(new Date("2026-12-16T19:06:00Z"));
    expect((await jobs(tenantId)).find((j) => j.day === "2026-12-16")?.status).toBe("done");
  });

  const addViolation = (tenantId: string, vehicleId: string, type: string, at: string) => query(
    `insert into violations (id, tenant_id, rule_id, rule_name, entity, type, vehicle_id, recorded_value, threshold, severity, occurred_at, dedupe_key)
     values (?, ?, 'r1', 'Speed', 'vehicles', ?, ?, '44 km/h', '30 km/h', 'high', ?, ?)`,
    [randomUUID(), tenantId, type, vehicleId, at, randomUUID()],
  );
  const addAlert = (tenantId: string, vehicleId: string, type: string, at: string) => query(
    `insert into fleet_alerts (id, tenant_id, type, severity, status, vehicle_id, triggered_at) values (?, ?, ?, 'high', 'open', ?, ?)`,
    [randomUUID(), tenantId, type, vehicleId, at],
  );

  it("counts violations on Lagos days", async () => {
    const { tenantId, vehicleId } = await addTenant();
    await addViolation(tenantId, vehicleId, "overspeeding", "2026-12-16T17:46:00Z");
    await addViolation(tenantId, vehicleId, "overspeeding", "2026-12-16T18:19:00Z");
    await addViolation(tenantId, vehicleId, "restricted_hours", "2026-12-16T23:30:00Z");
    const counts = await violations.dailyCounts(tenantId, new Date("2026-12-15T00:00:00Z"), new Date("2026-12-18T00:00:00Z"), "Africa/Lagos");
    expect(counts.sort((a, b) => a.day.localeCompare(b.day))).toEqual([
      { vehicleId, driverId: null, day: "2026-12-16", type: "overspeeding", count: 2 },
      { vehicleId, driverId: null, day: "2026-12-17", type: "restricted_hours", count: 1 },
    ]);
  });

  it("counts alarms per vehicle without the violation alerts", async () => {
    const { tenantId, vehicleId } = await addTenant();
    await addAlert(tenantId, vehicleId, "power_cut", "2026-12-16T10:00:00Z");
    await addAlert(tenantId, vehicleId, "violation", "2026-12-16T10:05:00Z");
    await addAlert(tenantId, vehicleId, "power_cut", "2026-12-17T10:00:00Z");
    const rows = await countAlarms(fleet.em.getConnection(), tenantId, new Date("2026-12-15T23:00:00Z"), new Date("2026-12-16T23:00:00Z"));
    expect(rows).toEqual([{ vehicleId, type: "power_cut", count: 1 }]);
  });

  it("stores each vehicle's tracker state, violations and alarms for the day", async () => {
    const { tenantId, vehicleId } = await addTenant();
    await addViolation(tenantId, vehicleId, "overspeeding", "2026-12-16T17:46:00Z");
    await addViolation(tenantId, vehicleId, "overspeeding", "2026-12-15T17:46:00Z");
    await addAlert(tenantId, vehicleId, "power_cut", "2026-12-16T12:00:00Z");
    await query(`update fleet_devices set last_seen = '2026-12-16T19:00:00Z' where vehicle_id = ?`, [vehicleId]);
    await service.run(new Date("2026-12-16T19:02:00Z"));
    const [row] = await query(`select summary from fleet_device_insight_digests where tenant_id = ? and day = '2026-12-16'`, [tenantId]);
    const summary = row.summary as { totals: Record<string, number>; vehicles: Array<Record<string, unknown>>; issues: Array<{ kind: string }> };
    expect(summary.totals).toMatchObject({ violations: 1, alarms: 1 });
    expect(summary.vehicles[0]).toMatchObject({
      vehicleId, trackerStatus: "online", lastSeen: "2026-12-16T19:00:00.000Z", violations: 1, violationsByType: { overspeeding: 1 }, alarms: 1, alarmsByType: { power_cut: 1 }, gpsFix: false, externalPower: true,
    });
    expect(summary.issues.map((i) => i.kind)).toEqual(["no_gps"]);
  });
});
