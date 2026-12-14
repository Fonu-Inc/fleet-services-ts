/** Page and limit from the query string, clamped to whole numbers of at least 1 (a negative offset is a driver 500). */
export function positiveInt(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  return Math.max(1, Math.floor(value));
}
