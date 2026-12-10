import { buildQuotaAllowance } from "../../shared/domain/allowance";

export type DriverRosterRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  licenseNumber: string;
  status: string;
  behaviorScore: number | null;
  trips: number;
  completedTrips: number;
  preferredChannel: string;
};

export const DRIVER_SCORE_BANDS = ["excellent", "strong", "fair", "poor", "unscored"] as const;
export type DriverScoreBand = (typeof DRIVER_SCORE_BANDS)[number];

export const DRIVER_TRIP_BANDS = ["0", "1-50", "51-200", "201-500", "500+"] as const;
export type DriverTripBand = (typeof DRIVER_TRIP_BANDS)[number];

export type DriverRosterFilters = {
  query?: string;
  scoreBand?: string;
  tripBand?: string;
  preferredChannel?: string;
};

/**
 * The chip beside a driver's score. Bands are named rather than numeric so the
 * roster, the filter and the detail header can never disagree about where
 * "Strong" ends.
 */
export function scoreBandFor(score: number | null | undefined): DriverScoreBand {
  if (score === null || score === undefined) return "unscored";
  if (score >= 90) return "excellent";
  if (score >= 75) return "strong";
  if (score >= 60) return "fair";
  return "poor";
}

export function tripBandFor(trips: number): DriverTripBand {
  if (trips <= 0) return "0";
  if (trips <= 50) return "1-50";
  if (trips <= 200) return "51-200";
  if (trips <= 500) return "201-500";
  return "500+";
}

/**
 * Search covers name, phone and licence because that is what the box promises,
 * and an operator looking a driver up has one of the three in front of them.
 */
export function applyDriverRosterFilters<T extends DriverRosterRow>(
  drivers: T[],
  filters: DriverRosterFilters,
): T[] {
  const term = filters.query?.trim().toLowerCase();
  const digits = nationalDigits(term ?? "");

  return drivers.filter((driver) => {
    if (filters.scoreBand && scoreBandFor(driver.behaviorScore) !== filters.scoreBand) return false;
    if (filters.tripBand && tripBandFor(driver.completedTrips) !== filters.tripBand) return false;
    if (filters.preferredChannel && driver.preferredChannel !== filters.preferredChannel) return false;
    if (!term) return true;

    const matchesText = [driver.name, driver.licenseNumber, driver.email].some((field) =>
      (field ?? "").toLowerCase().includes(term),
    );
    // Numbers are compared as national significant digits, so 0801 234 5678,
    // 8012345678 and +234 801 234 5678 all find the same driver.
    const matchesPhone =
      digits.length >= 3 && nationalDigits(driver.phone ?? "").includes(digits);

    return matchesText || matchesPhone;
  });
}

const COMPLETED_JOB_STATUSES = new Set(["delivered", "completed"]);
// Started and not yet delivered. An assigned job the driver has not set off on
// does not put them on a job.
const ON_JOB_STATUSES = new Set(["en-route", "arrived", "loaded", "in_progress"]);

export type DriverJobTally = { trips: number; completedTrips: number; onJob: boolean };

/** Per driver: jobs assigned (not cancelled), jobs delivered, and whether one is under way now. */
export function tallyDriverJobs(
  jobs: Array<{ assignedDriverId: string | null; status: string }>,
): Map<string, DriverJobTally> {
  const tally = new Map<string, DriverJobTally>();
  for (const job of jobs) {
    if (!job.assignedDriverId || job.status === "cancelled") continue;
    const entry = tally.get(job.assignedDriverId) ?? { trips: 0, completedTrips: 0, onJob: false };
    entry.trips += 1;
    if (COMPLETED_JOB_STATUSES.has(job.status)) entry.completedTrips += 1;
    if (ON_JOB_STATUSES.has(job.status)) entry.onJob = true;
    tally.set(job.assignedDriverId, entry);
  }
  return tally;
}

export const EMPTY_DRIVER_JOB_TALLY: DriverJobTally = { trips: 0, completedTrips: 0, onJob: false };

export function summarizeDriverStatuses(drivers: Array<{ status: string }>) {
  const counts = { total: 0, active: 0, available: 0, offline: 0, suspended: 0 };
  for (const driver of drivers) {
    counts.total += 1;
    if (driver.status === "active") counts.active += 1;
    else if (driver.status === "available") counts.available += 1;
    else if (driver.status === "offline") counts.offline += 1;
    else if (driver.status === "suspended") counts.suspended += 1;
  }
  return counts;
}

export const LICENCE_EXPIRING_WITHIN_DAYS = 30;

export type LicenceState = "valid" | "expiring" | "expired" | "unknown";

/**
 * The compliance rate is over drivers with a recorded expiry: a licence with no
 * date on file is counted on its own (noExpiry) rather than silently lowering
 * the rate.
 */
export function summarizeDriverLicences(states: LicenceState[]) {
  const counts = { total: states.length, valid: 0, expiring: 0, expired: 0, noExpiry: 0 };
  for (const state of states) {
    if (state === "unknown") counts.noExpiry += 1;
    else counts[state] += 1;
  }
  const known = counts.total - counts.noExpiry;
  return {
    ...counts,
    complianceRate: known > 0 ? Math.round((counts.valid / known) * 100) : null,
    expiringWithinDays: LICENCE_EXPIRING_WITHIN_DAYS,
  };
}

export function buildDriverAllowance(limit: number | null, used: number) {
  return buildQuotaAllowance(limit, used);
}

/**
 * Strips a number to its national significant digits: punctuation gone, then
 * the +234 country code or the trunk 0, whichever it was written with.
 */
function nationalDigits(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.startsWith("234")) return digits.slice(3);
  if (digits.startsWith("0")) return digits.replace(/^0+/, "");
  return digits;
}

/**
 * The drivers an owner operator may see: those assigned to one of their own
 * vehicles. An unassigned driver belongs to the tenant at large, not to any one
 * operator, so it is excluded rather than shared.
 */
export function ownedDriverIdsFrom(
  ownedVehicleIds: Iterable<string>,
  drivers: Array<{ id: string; assignedVehicleId: string | null }>,
): Set<string> {
  const vehicles = new Set(ownedVehicleIds);
  return new Set(
    drivers
      .filter((driver) => driver.assignedVehicleId !== null && vehicles.has(driver.assignedVehicleId))
      .map((driver) => driver.id),
  );
}
