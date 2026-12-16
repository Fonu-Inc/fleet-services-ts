import type { DispatchActiveJob } from "../../dispatch/domain/ports/dispatch-jobs-reader.port";

/** Before loading the vehicle heads for the pickup, after it for the dropoff. */
const TO_PICKUP = new Set(["assigned", "en-route"]);

export type JobDestination = { kind: "pickup" | "dropoff"; latitude: number; longitude: number; address: string };

export function jobDestination(job: Pick<DispatchActiveJob, "status" | "waypoints">): JobDestination | null {
  const kind = TO_PICKUP.has(job.status) ? "pickup" : "dropoff";
  const ordered = [...job.waypoints].sort((a, b) => a.sequence - b.sequence);
  const point = kind === "pickup" ? ordered.find((w) => w.type === "pickup") : [...ordered].reverse().find((w) => w.type === "dropoff");
  if (!point || point.latitude === null || point.longitude === null) return null;
  return { kind, latitude: point.latitude, longitude: point.longitude, address: point.address };
}
