import { escapeCsvValue } from '@shared/csv';
import { INSTALLATION_TIME_ZONE } from '@shared/devices';
import { canonicalTimeZone } from './contexts/installation/domain/installer-preferences';

/** Helpers for CSV exports meant for people: labels, local times, no raw ISO stamps. */

/** The viewer's IANA zone when it is one the runtime knows; Africa/Lagos otherwise. */
export function exportTimeZone(value?: string): string {
  return (value?.trim() && canonicalTimeZone(value.trim())) || INSTALLATION_TIME_ZONE;
}

/** "09 Dec 2026, 14:05" in the given zone; empty for no date. */
export function csvDateTime(value: string | Date | null | undefined, timeZone: string): string {
  if (!value) return '';
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/** `organization.user.removed` → "Organization user removed"; `ENTERPRISE_ADMIN` → "Enterprise admin". */
export function humanize(value: string | null | undefined): string {
  const words = (value ?? '').replace(/[._-]+/g, ' ').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

export function csvTable(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  return [headers, ...rows].map((row) => row.map((cell) => escapeCsvValue(cell)).join(',')).join('\n');
}
