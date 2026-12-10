import { describe, expect, it, vi } from "vitest";
import { DashboardUseCase } from "../../../apps/fleet/src/contexts/fleet/reports/application/dashboard.use-case";
import { ExportUseCase } from "../../../apps/fleet/src/contexts/fleet/reports/application/export.use-case";
import { ActivityTrendUseCase } from "../../../apps/fleet/src/contexts/fleet/reports/application/activity-trend.use-case";
import { jobInScope, type OwnerScope } from "../../../apps/fleet/src/contexts/fleet/reports/domain/owner-scope";
import { Vehicle } from "../../../apps/fleet/src/contexts/fleet/vehicles/domain/entities/vehicle.entity";
import { Driver } from "../../../apps/fleet/src/contexts/fleet/drivers/domain/entities/driver.entity";
import { Device } from "../../../apps/fleet/src/contexts/fleet/devices/domain/entities/device.entity";
import { InMemoryDeviceRepository } from "../../../apps/fleet/src/contexts/fleet/devices/infrastructure/repositories/in-memory-device.repository";
import { InMemoryVehiclePositionRepository } from "../../../apps/fleet/src/contexts/fleet/tracking/infrastructure/in-memory-vehicle-position.repository";
import { InMemoryAlertRepository } from "../../../apps/fleet/src/contexts/fleet/alerts/infrastructure/in-memory-alert.repository";
import { Alert } from "../../../apps/fleet/src/contexts/fleet/alerts/domain/alert.entity";
import type { DispatchJob } from "../../../apps/fleet/src/contexts/fleet/dispatch/domain/ports/dispatch-jobs-reader.port";

const vehicle = (id: string) =>
  Vehicle.create({ id, plateNumber: `P-${id}`, model: "Truck", tenantId: "t1", status: "active" as any, assignedDriverId: null, gpsDevice: null } as any);

const driver = (id: string, assignedVehicleId: string | null) =>
  Driver.create({ id, name: `D ${id}`, licenseNumber: `L-${id}`, tenantId: "t1", status: "active" as any, assignedVehicleId, contactChannels: { whatsappNumber: null, smsNumber: null, voiceNumber: null } });

const job = (id: string, assignedVehicleId: string | null, assignedDriverId: string | null): DispatchJob => {
  const now = new Date().toISOString();
  return { id, reference: id, status: "pending", assignedVehicleId, assignedDriverId, amountNgn: 0, createdAt: now, updatedAt: now } as DispatchJob;
};

const mine: OwnerScope = { vehicleIds: new Set(["v-mine"]), driverIds: new Set(["d-mine"]) };
const vehicles = [vehicle("v-mine"), vehicle("v-other")];
const drivers = [driver("d-mine", "v-mine"), driver("d-other", "v-other")];
const jobs = [job("j-vehicle", "v-mine", null), job("j-driver", null, "d-mine"), job("j-other", "v-other", "d-other")];

describe("owner operator report scope", () => {
  it("keeps a job when either its vehicle or its driver is the operator's", () => {
    expect(jobs.filter((j) => jobInScope(mine, j)).map((j) => j.id)).toEqual(["j-vehicle", "j-driver"]);
    expect(jobs.filter((j) => jobInScope(null, j))).toHaveLength(3);
  });

  it("counts only the operator's records on the dashboard and does not cache them for the tenant", async () => {
    const dashboard = new DashboardUseCase(
      { findAll: vi.fn().mockResolvedValue(vehicles) } as any,
      { findAll: vi.fn().mockResolvedValue(drivers) } as any,
      { listJobs: vi.fn().mockResolvedValue(jobs) } as any,
      { findAll: vi.fn().mockResolvedValue([]) } as any,
      new InMemoryVehiclePositionRepository(),
    );

    const scoped = await dashboard.execute("t1", mine);
    expect(scoped.vehicles.total).toBe(1);
    expect(scoped.drivers.total).toBe(1);
    expect(scoped.jobs.total).toBe(2);

    const whole = await dashboard.execute("t1");
    expect(whole.vehicles.total).toBe(2);
    expect(whole.jobs.total).toBe(3);
  });

  it("exports only the operator's vehicles", async () => {
    const exporter = new ExportUseCase(
      {} as any,
      { findAll: vi.fn().mockResolvedValue(vehicles) } as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const csv = await exporter.toCsv("vehicles", "t1", mine);
    expect(csv).toContain("v-mine");
    expect(csv).not.toContain("v-other");
  });

  it("charts only the operator's jobs", async () => {
    // Today's buckets start at 08:00 Lagos, so pin the clock inside them.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T11:00:00Z"));
    try {
      const createdNow = jobs.map((j) => ({ ...j, createdAt: new Date().toISOString() }));
      const trend = new ActivityTrendUseCase({ listJobs: vi.fn().mockResolvedValue(createdNow) } as any);
      const points = await trend.execute("t1", "today", mine);
      expect(points.reduce((n, p) => n + p.created, 0)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("device list scoped to an owner operator", () => {
  const device = (id: string, vehicleId: string | null) =>
    Device.create({
      id,
      imei: `35977909${id.padStart(7, "0")}`.slice(0, 15),
      manufacturer: "Teltonika",
      model: "FMB920",
      firmwareVersion: "3.28.07",
      tenantId: "t1",
      lifecycleStatus: vehicleId ? "assigned" : "registered",
      vehicleId,
      signalStrength: null,
      batteryLevel: null,
      lastSeen: null,
      assignedAt: vehicleId ? new Date().toISOString() : null,
    });

  it("returns only devices installed on the operator's vehicles", async () => {
    const repo = new InMemoryDeviceRepository();
    await repo.save(device("1", "v-mine"));
    await repo.save(device("2", "v-other"));
    await repo.save(device("3", null));

    const ids = (await repo.findAll({ tenantId: "t1", vehicleIdIn: ["v-mine"] })).map((d) => d.id);
    expect(ids).toEqual(["1"]);
    expect(await repo.findAll({ tenantId: "t1", vehicleIdIn: [] })).toHaveLength(0);
    expect(await repo.findAll({ tenantId: "t1" })).toHaveLength(3);
  });
});

describe("alert stats scoped to an owner operator", () => {
  const alert = (id: string, vehicleId: string | null) =>
    Alert.create({ id, tenantId: "t1", type: "speeding", severity: "low", status: "open" as any, vehicleId, jobId: null, details: {}, triggeredAt: new Date(), acknowledgedAt: null, resolvedAt: null, escalatedAt: null, acknowledgedBy: null, resolvedBy: null });

  it("counts only alerts on the operator's vehicles", async () => {
    const repo = new InMemoryAlertRepository();
    await repo.save(alert("a1", "v-mine"));
    await repo.save(alert("a2", "v-other"));
    await repo.save(alert("a3", null));

    const total = (counts: Array<{ count: number }>) => counts.reduce((n, c) => n + c.count, 0);
    expect(total(await repo.countBy("t1", ["v-mine"]))).toBe(1);
    expect(total(await repo.countBy("t1", []))).toBe(0);
    expect(total(await repo.countBy("t1"))).toBe(3);
  });
});
