import { describe, expect, it } from "vitest";
import { buildHistory } from "../../../apps/fleet/src/contexts/fleet/reports/application/insights-history.use-case";

const event = (type: string, iso: string) => ({ type, occurredAt: new Date(iso) }) as never;

describe("buildHistory", () => {
  it("is null with no driving and no events", () => {
    expect(buildHistory([], [])).toBeNull();
  });

  it("merges driving and events per Lagos day, oldest first", () => {
    const history = buildHistory(
      [{ vehicleId: "v1", date: "2026-12-10", distanceKm: 42.5, drivingMinutes: 80, idleMinutes: 12, trips: 3, nightTrips: 1 }],
      [
        event("harsh_braking", "2026-12-10T10:00:00Z"),
        event("overspeeding", "2026-12-09T23:30:00Z"),
        event("harsh_braking", "2026-12-08T12:00:00Z"),
      ],
    );
    expect(history).toMatchObject([
      { date: "2026-12-08", harshBraking: 1, trips: 0 },
      { date: "2026-12-10", distanceKm: 42.5, trips: 3, nightTrips: 1, harshBraking: 1, overspeeding: 1 },
    ]);
  });

  it("counts recorded violations a day has no behaviour events for, without double counting", () => {
    const violation = (day: string, type: string, count: number) => ({ vehicleId: "v1", driverId: null, day, type, count }) as never;
    const history = buildHistory(
      [{ vehicleId: "v1", date: "2026-12-16", distanceKm: 6.4, drivingMinutes: 30, idleMinutes: 1, trips: 3, nightTrips: 0 }],
      [event("overspeeding", "2026-12-16T17:46:00Z")],
      [violation("2026-12-16", "overspeeding", 9), violation("2026-12-16", "restricted_hours", 2), violation("2026-12-14", "harsh_braking", 1)],
    );
    expect(history).toMatchObject([
      { date: "2026-12-14", harshBraking: 1, overspeeding: 0 },
      { date: "2026-12-16", overspeeding: 9, harshBraking: 0, trips: 3 },
    ]);
  });
});

