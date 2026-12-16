import { describe, expect, it } from "vitest";
import { jobDestination, jobEta } from "../../../apps/fleet/src/contexts/fleet/tracking/domain/job-eta";

const waypoints = [
  { sequence: 2, type: "dropoff" as const, address: "Ikeja", latitude: 6.6018, longitude: 3.3515 },
  { sequence: 1, type: "pickup" as const, address: "Apapa", latitude: 6.4474, longitude: 3.3903 },
];

describe("job ETA", () => {
  it("heads for the pickup before loading and the dropoff after", () => {
    expect(jobDestination({ status: "en-route", waypoints })?.address).toBe("Apapa");
    expect(jobDestination({ status: "loaded", waypoints })?.address).toBe("Ikeja");
  });

  it("has no destination when the waypoint has no coordinates", () => {
    expect(jobDestination({ status: "loaded", waypoints: [{ ...waypoints[0], latitude: null }] })).toBeNull();
  });

  it("uses the vehicle's speed when it is moving and 30 km/h when it is not", () => {
    const destination = jobDestination({ status: "loaded", waypoints })!;
    const from = { latitude: 6.4474, longitude: 3.3903 };
    const now = Date.parse("2026-12-16T09:00:00Z");
    const moving = jobEta({ ...from, speedKph: 60 }, destination, now);
    const stopped = jobEta({ ...from, speedKph: 0 }, destination, now);
    expect(moving.distanceKm).toBeGreaterThan(20);
    expect(stopped.minutes).toBe(moving.minutes * 2);
    expect(moving.at).toBe(new Date(now + moving.minutes * 60_000).toISOString());
  });
});
