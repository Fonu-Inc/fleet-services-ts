import type { DispatchActiveJob } from "../../dispatch/domain/ports/dispatch-jobs-reader.port";

/** Before loading the vehicle heads for the pickup, after it for the dropoff. */
const TO_PICKUP = new Set(["assigned", "en-route"]);
/** Roads are longer than the straight line; 1.3 is the usual urban detour factor. */
const ROAD_FACTOR = 1.3;
/** Below this the vehicle is stopped or crawling, so its speed says nothing about the trip. */
const MIN_TRUSTED_KPH = 15;
const FALLBACK_KPH = 30;

export type JobDestination = { kind: "pickup" | "dropoff"; latitude: number; longitude: number; address: string };

export type JobEta = { destination: JobDestination; distanceKm: number; minutes: number; at: string };

export function jobDestination(job: Pick<DispatchActiveJob, "status" | "waypoints">): JobDestination | null {
  const kind = TO_PICKUP.has(job.status) ? "pickup" : "dropoff";
  const ordered = [...job.waypoints].sort((a, b) => a.sequence - b.sequence);
  const point = kind === "pickup" ? ordered.find((w) => w.type === "pickup") : [...ordered].reverse().find((w) => w.type === "dropoff");
  if (!point || point.latitude === null || point.longitude === null) return null;
  return { kind, latitude: point.latitude, longitude: point.longitude, address: point.address };
}

export function jobEta(
  position: { latitude: number; longitude: number; speedKph: number | null },
  destination: JobDestination,
  now: number,
): JobEta {
  const distanceKm = Math.round(haversineKm(position.latitude, position.longitude, destination.latitude, destination.longitude) * ROAD_FACTOR * 10) / 10;
  const speed = position.speedKph !== null && position.speedKph >= MIN_TRUSTED_KPH ? position.speedKph : FALLBACK_KPH;
  const minutes = Math.round((distanceKm / speed) * 60);
  return { destination, distanceKm, minutes, at: new Date(now + minutes * 60_000).toISOString() };
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
