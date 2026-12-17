import { describe, expect, it } from "vitest";
import { buildDigest, scopeDigest, type DigestTracker } from "../../../apps/fleet/src/device-insights.domain";

const now = new Date("2026-12-16T19:00:00Z");
const tracker = (over: Partial<DigestTracker> = {}): DigestTracker => ({
  deviceId: "d1", imei: "860000000000001", vehicleId: "v1", vehicleLabel: "Lexus RX350 APP178JS", heartbeat: "online",
  lastSeen: "2026-12-16T18:58:00.000Z", batteryLevel: 80, verificationStatus: null, carrierBlocked: false, externalPower: true, gpsFix: true, ...over,
});

describe("device insights detail", () => {
  it("keeps each vehicle's tracker state, violations and alarms, and totals them", () => {
    const digest = buildDigest(
      "2026-12-16",
      "Africa/Lagos",
      [tracker(), tracker({ deviceId: "d2", vehicleId: "v2", vehicleLabel: "Actros", heartbeat: "offline", gpsFix: false, externalPower: false })],
      [{ vehicleId: "v1", distanceKm: 6.4, drivingMinutes: 30, idleMinutes: 1, trips: 3 }],
      now,
      [{ vehicleId: "v1", violations: { overspeeding: 9 }, alarms: { power_cut: 1 } }],
    );
    expect(digest.vehicles[0]).toMatchObject({
      vehicleId: "v1", imei: "860000000000001", lastSeen: "2026-12-16T18:58:00.000Z", batteryLevel: 80, gpsFix: true,
      violations: 9, violationsByType: { overspeeding: 9 }, alarms: 1, alarmsByType: { power_cut: 1 }, drivingMinutes: 30,
    });
    expect(digest.totals).toMatchObject({ trackers: 2, online: 1, offline: 1, violations: 9, alarms: 1, idleMinutes: 1, trips: 3 });
    expect(digest.issues.filter((i) => i.vehicleId === "v2").map((i) => i.kind)).toEqual(["offline", "power_lost", "no_gps"]);
    expect(scopeDigest(digest, new Set(["v2"])).totals).toMatchObject({ trackers: 1, violations: 0, alarms: 0 });
  });

  it("raises no GPS issue for a tracker that never reported", () => {
    const digest = buildDigest("2026-12-16", "Africa/Lagos", [tracker({ heartbeat: "never_reported", lastSeen: null, gpsFix: false })], [], now);
    expect(digest.issues.map((i) => i.kind)).toEqual(["never_reported"]);
  });
});
