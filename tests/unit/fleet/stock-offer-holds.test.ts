import { describe, expect, it } from "vitest";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { StockOfferHoldUseCases } from "../../../apps/fleet/src/contexts/fleet/devices/application/use-cases/stock-offer-holds.use-cases";
import { Device } from "../../../apps/fleet/src/contexts/fleet/devices/domain/entities/device.entity";
import { InMemoryDeviceRepository } from "../../../apps/fleet/src/contexts/fleet/devices/infrastructure/repositories/in-memory-device.repository";

const unit = (id: string, model: string, createdAt: string, extra: Partial<Parameters<typeof Device.create>[0]> = {}) =>
  Device.create({
    id, imei: `35693803564${id.padStart(4, "0")}`, manufacturer: "TrackerKing", model, firmwareVersion: "1.0.0",
    tenantId: SYSTEM_TENANT_ID, lifecycleStatus: "assignable", vehicleId: null, signalStrength: null, batteryLevel: null,
    lastSeen: null, assignedAt: null, createdAt, ...extra,
  });

async function seeded() {
  const repo = new InMemoryDeviceRepository();
  await repo.save(unit("2", "EC33", "2026-01-02T00:00:00.000Z"));
  await repo.save(unit("1", "EC33", "2026-01-01T00:00:00.000Z"));
  await repo.save(unit("3", "ec33 ", "2026-01-03T00:00:00.000Z"));
  await repo.save(unit("4", "EC33", "2026-01-04T00:00:00.000Z", { lifecycleStatus: "faulty" }));
  await repo.save(unit("5", "Other", "2026-01-05T00:00:00.000Z"));
  return { repo, holds: new StockOfferHoldUseCases(repo) };
}

describe("stock offer holds", () => {
  it("holds only free units of the model, oldest first, and never the same unit twice", async () => {
    const { holds } = await seeded();

    expect(await holds.hold("trackerking", "EC33", 2)).toEqual(["1", "2"]);
    expect(await holds.hold("TrackerKing", "EC33", 5)).toEqual(["3"]);
    expect(await holds.hold("TrackerKing", "EC33", 1)).toEqual([]);
  });

  it("releases only stock-offer holds, so a repeat release is a no-op", async () => {
    const { repo, holds } = await seeded();
    await holds.hold("TrackerKing", "EC33", 1);

    expect(await holds.release(["1", "2"])).toBe(1);
    expect(await holds.release(["1"])).toBe(0);
    expect((await repo.findByIdAcrossTenants("1"))?.holdCause).toBeNull();
  });

  it("moves only held units to the tenant and treats a repeat transfer as done", async () => {
    const { repo, holds } = await seeded();
    await holds.hold("TrackerKing", "EC33", 1);

    expect(await holds.transfer("tenant-a", ["1", "2"])).toEqual(["1"]);
    expect(await repo.findByIdAcrossTenants("1")).toMatchObject({ tenantId: "tenant-a", holdCause: null, status: "assigned" });
    expect(await holds.transfer("tenant-a", ["1"])).toEqual(["1"]);
  });

  it("returns only unfitted, unheld units from the tenant, and treats a repeat return as done", async () => {
    const { repo, holds } = await seeded();
    await holds.hold("TrackerKing", "EC33", 2);
    await holds.transfer("tenant-a", ["1", "2"]);
    const fitted = (await repo.findByIdAcrossTenants("2"))!;
    await repo.save(fitted.update({ vehicleId: "vehicle-1", lifecycleStatus: "assigned" }));

    expect(await holds.returnUnits("tenant-a", ["1", "2"])).toEqual(["1"]);
    expect(await repo.findByIdAcrossTenants("1")).toMatchObject({ tenantId: SYSTEM_TENANT_ID, holdCause: null, assignedAt: null });
    expect(await holds.returnUnits("tenant-a", ["1"])).toEqual(["1"]);
    expect(await holds.returnUnits(SYSTEM_TENANT_ID, ["3"])).toEqual([]);
  });
});
