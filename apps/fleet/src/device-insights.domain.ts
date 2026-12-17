import type { DeviceHeartbeat } from "./contexts/fleet/devices/domain/device-heartbeat";

export const DIGEST_SEND_HOUR = 20;
export const DEFAULT_DIGEST_TIME_ZONE = "Africa/Lagos";
export const LOW_BATTERY_PERCENT = 20;

export const DEVICE_ISSUE_KINDS = [
  "offline",
  "never_reported",
  "carrier_blocked",
  "power_lost",
  "low_battery",
  "no_gps",
  "device_check_failed",
] as const;
export type DeviceIssueKind = (typeof DEVICE_ISSUE_KINDS)[number];

export type DigestTracker = {
  deviceId: string;
  imei: string;
  vehicleId: string;
  vehicleLabel: string;
  heartbeat: DeviceHeartbeat;
  lastSeen: string | null;
  batteryLevel: number | null;
  verificationStatus: string | null;
  carrierBlocked: boolean;
  externalPower: boolean | null;
  /** Whether the latest report had a satellite fix; null when unknown. */
  gpsFix: boolean | null;
};

/** One vehicle's violations and tracker alarms on the day, by type. */
export type DigestEvents = { vehicleId: string; violations: Record<string, number>; alarms: Record<string, number> };

export type DigestActivity = { vehicleId: string; distanceKm: number; drivingMinutes: number; idleMinutes: number; trips: number };

export type DeviceIssue = { kind: DeviceIssueKind; vehicleId: string; vehicleLabel: string; deviceId: string; detail: string };

export type VehicleInsight = {
  vehicleId: string;
  vehicleLabel: string;
  trackerStatus: DeviceHeartbeat;
  distanceKm: number;
  drivingMinutes: number;
  idleMinutes: number;
  trips: number;
  imei: string;
  lastSeen: string | null;
  batteryLevel: number | null;
  externalPower: boolean | null;
  gpsFix: boolean | null;
  violations: number;
  violationsByType: Record<string, number>;
  alarms: number;
  alarmsByType: Record<string, number>;
};

/** Device health and activity only: never coordinates, addresses or tracker command replies. */
export type DeviceInsightsDigest = {
  day: string;
  timeZone: string;
  totals: {
    trackers: number;
    online: number;
    offline: number;
    neverReported: number;
    vehiclesMoved: number;
    vehiclesParked: number;
    distanceKm: number;
    drivingMinutes: number;
    idleMinutes: number;
    trips: number;
    violations: number;
    alarms: number;
  };
  issues: DeviceIssue[];
  vehicles: VehicleInsight[];
};

const ISSUE_TEXT: Record<DeviceIssueKind, string> = {
  offline: "Tracker offline",
  never_reported: "Tracker has never reported",
  carrier_blocked: "Tracker blocked by the network check",
  power_lost: "Tracker lost vehicle power",
  low_battery: "Tracker battery low",
  no_gps: "Tracker has no GPS fix",
  device_check_failed: "Device check failed",
};

export function issueTitle(kind: DeviceIssueKind): string {
  return ISSUE_TEXT[kind];
}

/** A tenant's zone when it names a real one other than UTC, which is only the settings default; Lagos otherwise. */
export function digestTimeZone(configured: string | null | undefined): string {
  const zone = configured?.trim();
  if (!zone || zone.toUpperCase() === "UTC") return DEFAULT_DIGEST_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_DIGEST_TIME_ZONE;
  }
}

export function localClock(now: Date, timeZone: string): { day: string; hour: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/** The instant a wall-clock hour on a local day falls at, in that zone. */
export function localHourToUtc(day: string, hour: number, timeZone: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asLocal = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(guess - (asLocal - guess));
}

export function shiftDay(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function ago(lastSeen: string | null, now: Date): string {
  if (!lastSeen) return "No report yet";
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(lastSeen)) / 60_000));
  if (minutes < 60) return `Last report ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `Last report ${hours} h ago` : `Last report ${Math.round(hours / 24)} days ago`;
}

export function trackerIssues(tracker: DigestTracker, now: Date): DeviceIssue[] {
  const base = { vehicleId: tracker.vehicleId, vehicleLabel: tracker.vehicleLabel, deviceId: tracker.deviceId };
  const issues: DeviceIssue[] = [];
  if (tracker.carrierBlocked) issues.push({ ...base, kind: "carrier_blocked", detail: "Its SIM is not on the MTN network. Contact support to clear it." });
  if (tracker.heartbeat === "never_reported") issues.push({ ...base, kind: "never_reported", detail: "No report since it was fitted" });
  if (tracker.heartbeat === "offline") issues.push({ ...base, kind: "offline", detail: ago(tracker.lastSeen, now) });
  if (tracker.heartbeat !== "never_reported" && tracker.externalPower === false) {
    issues.push({ ...base, kind: "power_lost", detail: "Unplugged or the vehicle supply was cut" });
  }
  if (tracker.batteryLevel !== null && tracker.batteryLevel < LOW_BATTERY_PERCENT) {
    issues.push({ ...base, kind: "low_battery", detail: `Battery at ${tracker.batteryLevel}%` });
  }
  if (tracker.heartbeat !== "never_reported" && tracker.gpsFix === false) {
    issues.push({ ...base, kind: "no_gps", detail: "Its latest report had no satellite fix" });
  }
  if (tracker.verificationStatus === "failed") issues.push({ ...base, kind: "device_check_failed", detail: "Its first-report check after fitting failed" });
  return issues;
}

export function buildDigest(
  day: string,
  timeZone: string,
  trackers: DigestTracker[],
  activity: DigestActivity[],
  now: Date,
  events: DigestEvents[] = [],
): DeviceInsightsDigest {
  const byVehicle = new Map(activity.map((a) => [a.vehicleId, a]));
  const eventsOf = new Map(events.map((e) => [e.vehicleId, e]));
  const seen = new Set<string>();
  const vehicles: VehicleInsight[] = [];
  for (const tracker of trackers) {
    if (seen.has(tracker.vehicleId)) continue;
    seen.add(tracker.vehicleId);
    const a = byVehicle.get(tracker.vehicleId);
    const e = eventsOf.get(tracker.vehicleId);
    vehicles.push({
      vehicleId: tracker.vehicleId,
      vehicleLabel: tracker.vehicleLabel,
      trackerStatus: tracker.heartbeat,
      distanceKm: round1(a?.distanceKm ?? 0),
      drivingMinutes: Math.round(a?.drivingMinutes ?? 0),
      idleMinutes: Math.round(a?.idleMinutes ?? 0),
      trips: a?.trips ?? 0,
      imei: tracker.imei,
      lastSeen: tracker.lastSeen,
      batteryLevel: tracker.batteryLevel,
      externalPower: tracker.externalPower,
      gpsFix: tracker.gpsFix,
      violations: sum(e?.violations),
      violationsByType: e?.violations ?? {},
      alarms: sum(e?.alarms),
      alarmsByType: e?.alarms ?? {},
    });
  }
  vehicles.sort((x, y) => y.distanceKm - x.distanceKm || x.vehicleLabel.localeCompare(y.vehicleLabel));
  return {
    day,
    timeZone,
    totals: {
      ...vehicleTotals(vehicles),
      trackers: trackers.length,
      online: trackers.filter((t) => t.heartbeat === "online").length,
      offline: trackers.filter((t) => t.heartbeat === "offline").length,
      neverReported: trackers.filter((t) => t.heartbeat === "never_reported").length,
    },
    issues: trackers.flatMap((t) => trackerIssues(t, now)),
    vehicles,
  };
}

/** Only these vehicles, with totals worked out again, for a user who sees part of the account. */
export function scopeDigest(digest: DeviceInsightsDigest, vehicleIds: Set<string>): DeviceInsightsDigest {
  const vehicles = digest.vehicles.filter((v) => vehicleIds.has(v.vehicleId));
  const status = (s: DeviceHeartbeat) => vehicles.filter((v) => v.trackerStatus === s).length;
  return {
    ...digest,
    totals: {
      ...vehicleTotals(vehicles),
      trackers: vehicles.length,
      online: status("online"),
      offline: status("offline"),
      neverReported: status("never_reported"),
    },
    issues: digest.issues.filter((i) => vehicleIds.has(i.vehicleId)),
    vehicles,
  };
}

export function digestHeadline(digest: DeviceInsightsDigest): string {
  const n = digest.issues.length;
  if (n > 0) return `${n} tracker ${n === 1 ? "issue needs" : "issues need"} attention`;
  const { vehiclesMoved, distanceKm } = digest.totals;
  return `All trackers healthy · ${vehiclesMoved} ${vehiclesMoved === 1 ? "vehicle" : "vehicles"} drove ${distanceKm} km`;
}

function vehicleTotals(vehicles: VehicleInsight[]) {
  const moved = vehicles.filter((v) => v.distanceKm > 0 || v.trips > 0).length;
  const total = (pick: (v: VehicleInsight) => number | undefined) => vehicles.reduce((n, v) => n + (pick(v) ?? 0), 0);
  return {
    vehiclesMoved: moved,
    vehiclesParked: vehicles.length - moved,
    distanceKm: round1(total((v) => v.distanceKm)),
    drivingMinutes: total((v) => v.drivingMinutes),
    idleMinutes: total((v) => v.idleMinutes),
    trips: total((v) => v.trips),
    violations: total((v) => v.violations),
    alarms: total((v) => v.alarms),
  };
}

function sum(counts: Record<string, number> | undefined): number {
  return Object.values(counts ?? {}).reduce((n, c) => n + c, 0);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
