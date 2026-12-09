const lagosDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" });
const lagosTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hour12: false });

/** YYYY-MM-DD; a timestamp is read as its Lagos calendar day. Blank when missing or unreadable. */
export function exportDate(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const at = value instanceof Date ? value : new Date(value);
  return Number.isNaN(at.getTime()) ? "" : lagosDay.format(at);
}

/** YYYY-MM-DD HH:mm in Lagos time. */
export function exportDateTime(value: string | Date | null | undefined): string {
  const day = exportDate(value);
  if (!day || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value))) return day;
  return `${day} ${lagosTime.format(value instanceof Date ? value : new Date(value as string))}`;
}

/** Two decimal places, no currency symbol or grouping, so a spreadsheet reads it as a number. */
export function exportAmount(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "" : value.toFixed(2);
}

/** `in_progress` → `In progress`. */
export function humanize(value: string | null | undefined): string {
  if (!value) return "";
  const words = value.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
