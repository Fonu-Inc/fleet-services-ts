import { describe, expect, it, vi } from "vitest";
import { CarrierUsageSyncService } from "../../../apps/auth/src/carrier-usage-sync.service";
import { InMemoryBundleAllocationRepository } from "../../../apps/auth/src/in-memory-bundle-allocation.repository";
import { RecordBundleUsageUseCase } from "../../../apps/auth/src/record-bundle-usage.use-case";

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000);

async function setup(readings: Array<{ mobileNumber: string; usedMb: number }>) {
  const allocations = new InMemoryBundleAllocationRepository();
  const base = { tenantId: "t1", bundleId: "b1", dataUsedMb: 0, dataTotalMb: 1024, activatedAt: day(-3), paymentReference: "k", createdAt: day(-3), updatedAt: day(-3) };
  await allocations.save({ ...base, id: "live", mobileNumber: "2348030000001", status: "active", expiresAt: day(20) });
  await allocations.save({ ...base, id: "gone", mobileNumber: "2348030000002", status: "expired", expiresAt: day(-1) });
  const sims = { recordSimUsage: vi.fn(async () => {}) };
  const usage = vi.fn(async () => readings.map((r) => ({ ...r, observedAt: new Date() })));
  const sync = new CarrierUsageSyncService(
    { persistence: { backend: "in-memory" } } as never,
    allocations,
    [{ carrierId: "", usage }],
    new RecordBundleUsageUseCase(allocations, sims as never),
  );
  return { allocations, sims, usage, sync };
}

describe("carrier usage sync", () => {
  it("writes usage onto the active allocation and its SIM, never onto an expired one", async () => {
    const { allocations, sims, usage, sync } = await setup([
      { mobileNumber: "2348030000001", usedMb: 300 },
      { mobileNumber: "2348030000002", usedMb: 500 },
    ]);

    expect(await sync.run()).toBe(1);
    expect(usage).toHaveBeenCalledWith(["2348030000001"]);
    expect((await allocations.findById("live"))?.dataUsedMb).toBe(300);
    expect((await allocations.findById("gone"))?.dataUsedMb).toBe(0);
    expect(sims.recordSimUsage).toHaveBeenCalledWith("t1", "2348030000001", 300, expect.any(Date));
  });

  it("caps usage at the bundle size and never lowers it", async () => {
    const { allocations, sync } = await setup([{ mobileNumber: "2348030000001", usedMb: 5000 }]);
    await sync.run();
    expect((await allocations.findById("live"))?.dataUsedMb).toBe(1024);

    await allocations.recordUsage("live", 10, new Date());
    expect((await allocations.findById("live"))?.dataUsedMb).toBe(1024);
  });
});
