/**
 * The four buckets on the map legend and the bottom status bar.
 *
 * Order matters when a vehicle could qualify for two: a vehicle whose tracker
 * has gone quiet is offline whatever job it was carrying. A tracker that still
 * checks in without a GPS lock is connected, so its vehicle is not offline; it
 * is held where it was last fixed and never counted as moving. A vehicle on a job is "in progress" even when it is
 * stationary at a stop, which is why idle is only ever a vehicle with no job.
 */
export const LIVE_VEHICLE_STATUSES = ["active", "in_progress", "idle", "offline"] as const;

export type LiveVehicleStatus = (typeof LIVE_VEHICLE_STATUSES)[number];

export type LiveStatusCounts = Record<LiveVehicleStatus, number>;

/** Below this a vehicle is parked, not driving. GPS noise alone reads as a few kph. */
export const MOVING_SPEED_KPH = 5;

export type LiveStatusInput = {
  lastFixAt: string | null;
  speedKph: number | null;
  hasActiveJob: boolean;
  /** Last contact from the tracker, fix or not. */
  lastSeenAt?: string | null;
};

export function liveStatusFor(input: LiveStatusInput, offlineAfterMs: number, now = Date.now()): LiveVehicleStatus {
  const freshFix = isReporting(input.lastFixAt, offlineAfterMs, now);
  if (!freshFix && !isReporting(input.lastSeenAt ?? null, offlineAfterMs, now)) return "offline";
  if (input.hasActiveJob) return "in_progress";
  return freshFix && (input.speedKph ?? 0) > MOVING_SPEED_KPH ? "active" : "idle";
}

function isReporting(at: string | null, offlineAfterMs: number, now: number): boolean {
  if (!at) return false;
  const fixedAt = Date.parse(at);
  // An unreadable timestamp is not evidence the vehicle is reporting.
  if (Number.isNaN(fixedAt)) return false;
  return now - fixedAt <= offlineAfterMs;
}

export function emptyLiveCounts(): LiveStatusCounts {
  return { active: 0, in_progress: 0, idle: 0, offline: 0 };
}

export function countLiveStatuses(statuses: Iterable<LiveVehicleStatus>): LiveStatusCounts {
  const counts = emptyLiveCounts();
  for (const status of statuses) counts[status] += 1;
  return counts;
}

export function liveCountsEqual(a: LiveStatusCounts, b: LiveStatusCounts): boolean {
  return LIVE_VEHICLE_STATUSES.every((status) => a[status] === b[status]);
}
