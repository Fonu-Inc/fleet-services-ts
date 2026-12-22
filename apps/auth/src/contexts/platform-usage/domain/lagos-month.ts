/** "YYYY-MM" of the Lagos month before `now`. */
export function previousLagosMonth(now: Date): string {
  const lagos = new Date(now.getTime() + 60 * 60_000);
  return new Date(Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

/** The last millisecond of a Lagos month (UTC+1, no daylight saving). */
export function endOfLagosMonth(month: string): Date {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m, 1) - 60 * 60_000 - 1);
}
