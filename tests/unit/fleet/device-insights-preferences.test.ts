import { describe, expect, it } from "vitest";
import { wantsIssue } from "../../../apps/fleet/src/device-insights-digest.service";

describe("device insights digest rows per recipient", () => {
  it("drops offline and low-battery rows for recipients who switched those alerts off", () => {
    const off = { deviceOffline: false, deviceBattery: false };
    expect(wantsIssue(off, "offline")).toBe(false);
    expect(wantsIssue(off, "low_battery")).toBe(false);
    expect(wantsIssue(off, "power_lost")).toBe(true);
    expect(wantsIssue(undefined, "offline")).toBe(true);
    expect(wantsIssue({ deviceOffline: true }, "offline")).toBe(true);
  });
});
