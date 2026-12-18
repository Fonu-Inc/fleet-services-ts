import { describe, expect, it, vi } from "vitest";
import { EnabledBehaviorEventRepository, EnabledBehaviorTypes } from "../../../apps/fleet/src/behavior-event-gate";
import { DriverBehaviorUseCase } from "../../../apps/fleet/src/contexts/fleet/drivers/application/use-cases/driver-behavior.use-case";
import { InsightsHistoryUseCase } from "../../../apps/fleet/src/contexts/fleet/reports/application/insights-history.use-case";
import { InMemoryBehaviorEventRepository } from "../../../apps/fleet/src/in-memory-driver-behavior.repository";

const event = (id: string, type: "harsh_braking" | "harsh_cornering" | "overspeeding") => ({
  id, tenantId: "t1", driverId: "d1", vehicleId: "v1", type, severity: "medium" as const,
  speedKph: null, latitude: null, longitude: null, occurredAt: new Date("2026-12-15T10:00:00Z"), createdAt: new Date(),
});

function gate(activeTypes: string[]) {
  const listActiveRules = vi.fn().mockResolvedValue(activeTypes.map((type) => ({ type })));
  return { enabled: new EnabledBehaviorTypes({ listActiveRules } as never), listActiveRules };
}

describe("behaviour events follow the account's violation rules", () => {
  it("reads only the types with an active rule", async () => {
    const inner = new InMemoryBehaviorEventRepository();
    await inner.save(event("b", "harsh_braking"));
    await inner.save(event("c", "harsh_cornering"));
    await inner.save(event("s", "overspeeding"));
    const repo = new EnabledBehaviorEventRepository(inner, gate(["harsh_braking", "overspeeding", "restricted_hours"]).enabled);

    expect((await repo.findAll("t1")).map((e) => e.id).sort()).toEqual(["b", "s"]);
    expect(await repo.findAll("t1", { type: "harsh_cornering" })).toEqual([]);
    expect((await repo.findAll("t1", { type: "overspeeding" })).map((e) => e.id)).toEqual(["s"]);
  });

  it("reads nothing when no rule is active", async () => {
    const inner = new InMemoryBehaviorEventRepository();
    await inner.save(event("c", "harsh_cornering"));
    expect(await new EnabledBehaviorEventRepository(inner, gate([]).enabled).findAll("t1")).toEqual([]);
  });

  it("does not record a type the account has not switched on", async () => {
    const events = new InMemoryBehaviorEventRepository();
    const { enabled } = gate(["harsh_braking"]);
    const useCase = new DriverBehaviorUseCase(events, {} as never, {} as never, {} as never, enabled);

    expect(await useCase.recordEvent("t1", { driverId: "d1", vehicleId: "v1", type: "harsh_cornering", severity: "medium" })).toBeNull();
    expect(await useCase.recordEvent("t1", { driverId: "d1", vehicleId: "v1", type: "harsh_braking", severity: "medium" })).not.toBeNull();
    expect((await events.findAll("t1")).map((e) => e.type)).toEqual(["harsh_braking"]);
  });

  it("caches the rule read per tenant", async () => {
    const { enabled, listActiveRules } = gate(["harsh_braking"]);
    await enabled.forTenant("t1");
    await enabled.forTenant("t1");
    expect(listActiveRules).toHaveBeenCalledTimes(1);
  });

  it("insights leave out recorded violations of a type with no active rule", async () => {
    const insights = new InsightsHistoryUseCase(
      { findAll: vi.fn().mockResolvedValue([{ id: "v1", plateNumber: "ABC" }]) } as never,
      { findAll: vi.fn().mockResolvedValue([]) } as never,
      { findAll: vi.fn().mockResolvedValue([]) } as never,
      { read: vi.fn().mockResolvedValue([]) } as never,
      { dailyCounts: vi.fn().mockResolvedValue([
        { vehicleId: "v1", driverId: null, day: "2026-12-15", type: "harsh_braking", count: 2 },
        { vehicleId: "v1", driverId: null, day: "2026-12-15", type: "harsh_cornering", count: 3 },
      ]) },
      gate(["harsh_braking"]).enabled,
    );
    const [vehicle] = await insights.forVehicles("t1", 30, null);
    expect(vehicle.history?.[0]).toMatchObject({ harshBraking: 2, harshCornering: 0 });
  });
});
