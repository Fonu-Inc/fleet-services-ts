import { describe, expect, it } from "vitest";
import { fuelDrop } from "../../../apps/fleet/src/fuel-monitor.service";

const on = { fuelAnomalyAlertsEnabled: true, fuelDropThresholdPercent: 15 };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 8, minute));

describe("fuelDrop", () => {
  it("flags a fall at or above the threshold within 30 minutes", () => {
    expect(fuelDrop({ levelPercent: 80, recordedAt: at(0) }, { levelPercent: 60, recordedAt: at(5) }, on)).toEqual({
      previousPercent: 80, currentPercent: 60, dropPercent: 20, minutes: 5,
    });
    expect(fuelDrop({ levelPercent: 80, recordedAt: at(0) }, { levelPercent: 65, recordedAt: at(5) }, on)).not.toBeNull();
  });

  it("ignores small falls, refuels, slow consumption and a disabled tenant", () => {
    expect(fuelDrop({ levelPercent: 80, recordedAt: at(0) }, { levelPercent: 70, recordedAt: at(5) }, on)).toBeNull();
    expect(fuelDrop({ levelPercent: 30, recordedAt: at(0) }, { levelPercent: 90, recordedAt: at(5) }, on)).toBeNull();
    expect(fuelDrop({ levelPercent: 80, recordedAt: at(0) }, { levelPercent: 50, recordedAt: at(45) }, on)).toBeNull();
    expect(fuelDrop({ levelPercent: 80, recordedAt: at(0) }, { levelPercent: 40, recordedAt: at(5) }, { ...on, fuelAnomalyAlertsEnabled: false })).toBeNull();
    expect(fuelDrop(null, { levelPercent: 40, recordedAt: at(5) }, on)).toBeNull();
  });
});
