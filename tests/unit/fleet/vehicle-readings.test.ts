import { describe, expect, it } from "vitest";
import { readingsOf } from "../../../apps/fleet/src/vehicle-location.listener";

const envelope = (data: Record<string, unknown>) => ({
  id: "e1", type: "vehicle.location.updated", version: 1, occurred_at: "2026-12-10T10:00:00Z", tenant_id: "t1", data,
}) as never;

describe("readingsOf", () => {
  it("keeps a percentage fuel level and turns metres into km", () => {
    expect(readingsOf(envelope({ fuel_level: 42.5, odometer_m: 123_456 }))).toEqual({ fuelLevelPercent: 42.5, odometerKm: 123.5 });
  });

  it("drops readings the tracker did not send or that cannot be a percentage", () => {
    expect(readingsOf(envelope({}))).toEqual({ fuelLevelPercent: null, odometerKm: null });
    expect(readingsOf(envelope({ fuel_level: 180, odometer_m: -5 }))).toEqual({ fuelLevelPercent: null, odometerKm: null });
  });
});
