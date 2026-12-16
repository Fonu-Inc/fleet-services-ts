const BILLING_TIME_ZONE = 'Africa/Lagos';
const DAY_MS = 24 * 60 * 60 * 1000;

const lagosFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: BILLING_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Calendar date in Lagos as YYYY-MM-DD. */
export function lagosDate(at: Date): string {
  return lagosFormat.format(at);
}

export function addDaysToDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return shifted.toISOString().slice(0, 10);
}

/** Lagos has no daylight saving, so its midnight is always 23:00 UTC. */
export function msUntilNextLagosMidnight(now: Date): number {
  const next = Date.parse(`${addDaysToDate(lagosDate(now), 1)}T00:00:00+01:00`);
  return next - now.getTime();
}
