import { describe, expect, it } from "vitest";
import { jobDestination } from "../../../apps/fleet/src/contexts/fleet/tracking/domain/job-destination";

const waypoints = [
  { sequence: 2, type: "dropoff" as const, address: "Ikeja", latitude: 6.6018, longitude: 3.3515 },
  { sequence: 1, type: "pickup" as const, address: "Apapa", latitude: 6.4474, longitude: 3.3903 },
];

describe("job destination", () => {
  it("heads for the pickup before loading and the dropoff after", () => {
    expect(jobDestination({ status: "en-route", waypoints })?.address).toBe("Apapa");
    expect(jobDestination({ status: "loaded", waypoints })?.address).toBe("Ikeja");
  });

  it("has no destination when the waypoint has no coordinates", () => {
    expect(jobDestination({ status: "loaded", waypoints: [{ ...waypoints[0], latitude: null }] })).toBeNull();
  });
});
