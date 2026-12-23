import { INSTALLATION_TIME_ZONE, lagosDate, lagosDayBounds, lagosToday } from '@shared/devices';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import { INSTALLATION_SLOT_HOURS, type InstallationTimeSlot } from './installation-order';

export const DISPLAY_TIME_RANGES = ['today', 'last_7_days', 'last_30_days', 'last_90_days'] as const;
export type DisplayTimeRange = (typeof DISPLAY_TIME_RANGES)[number];

export const DISPLAY_LANGUAGES = ['en', 'ha', 'yo', 'ig', 'pcm'] as const;
export type DisplayLanguage = (typeof DISPLAY_LANGUAGES)[number];

/** Idle minutes before the portal signs the installer out. */
export const SESSION_TIMEOUT_MINUTES = [15, 30, 60, 120, 240, 480] as const;
export type SessionTimeoutMinutes = (typeof SESSION_TIMEOUT_MINUTES)[number];

export type InstallerDisplayPreferences = {
  timezone: string;
  defaultTimeRange: DisplayTimeRange;
  language: DisplayLanguage;
  sessionTimeoutMinutes: SessionTimeoutMinutes;
};

export const DEFAULT_DISPLAY_PREFERENCES: InstallerDisplayPreferences = {
  timezone: INSTALLATION_TIME_ZONE,
  defaultTimeRange: 'last_7_days',
  language: 'en',
  sessionTimeoutMinutes: 60,
};

export const INSTALLER_SET_AVAILABILITIES = ['available', 'unavailable'] as const;
export type InstallerSetAvailability = (typeof INSTALLER_SET_AVAILABILITIES)[number];

/** The days and two-hour slots the device partner set for the installer; empty lists restrict nothing. */
export type WorkSchedule = { workingDays: readonly string[]; timeSlots: readonly string[] };

export type PreferenceChange<T> = Partial<Record<keyof T, unknown>>;

const IANA_NAME = /^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/;
/** By getUTCDay(). */
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** The runtime's spelling of an IANA zone name, or null for an unknown name or an offset like +01:00. */
export function canonicalTimeZone(value: string): string | null {
  if (!IANA_NAME.test(value)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function timezone(value: unknown): string {
  const zone = typeof value === 'string' ? canonicalTimeZone(value.trim()) : null;
  if (!zone) throw new OnboardingValidationError('timezone', 'timezone must be an IANA time zone, such as Africa/Lagos');
  return zone;
}

function oneOf<T extends string>(field: string, allowed: readonly T[]): (value: unknown) => T {
  return (value) => {
    if (typeof value !== 'string' || !allowed.includes(value as T)) {
      throw new OnboardingValidationError(field, `${field} must be one of: ${allowed.join(', ')}`);
    }
    return value as T;
  };
}

type Validators<T> = { [K in keyof T]: (value: unknown) => T[K] };

function sessionTimeout(value: unknown): SessionTimeoutMinutes {
  if (!(SESSION_TIMEOUT_MINUTES as readonly unknown[]).includes(value)) {
    throw new OnboardingValidationError('sessionTimeoutMinutes', `sessionTimeoutMinutes must be one of: ${SESSION_TIMEOUT_MINUTES.join(', ')}`);
  }
  return value as SessionTimeoutMinutes;
}

const DISPLAY_FIELDS: Validators<InstallerDisplayPreferences> = {
  timezone,
  defaultTimeRange: oneOf('defaultTimeRange', DISPLAY_TIME_RANGES),
  language: oneOf('language', DISPLAY_LANGUAGES),
  sessionTimeoutMinutes: sessionTimeout,
};

function changed<T extends object>(current: T, change: PreferenceChange<T>, fields: Validators<T>): T {
  const keys = (Object.keys(fields) as Array<keyof T>).filter((key) => change[key] !== undefined);
  if (keys.length === 0) throw new OnboardingValidationError('body', 'Nothing to change');
  return { ...current, ...Object.fromEntries(keys.map((key) => [key, fields[key](change[key])])) };
}

export function displayPreferencesOf(stored: Partial<InstallerDisplayPreferences> | null): InstallerDisplayPreferences {
  return {
    timezone: stored?.timezone ?? DEFAULT_DISPLAY_PREFERENCES.timezone,
    defaultTimeRange: stored?.defaultTimeRange ?? DEFAULT_DISPLAY_PREFERENCES.defaultTimeRange,
    language: stored?.language ?? DEFAULT_DISPLAY_PREFERENCES.language,
    sessionTimeoutMinutes: stored?.sessionTimeoutMinutes ?? DEFAULT_DISPLAY_PREFERENCES.sessionTimeoutMinutes,
  };
}

export const installerSetAvailability = oneOf('availability', INSTALLER_SET_AVAILABILITIES);

/** The stored preferences with only the fields sent changed, each validated. */
export function changedDisplayPreferences(
  stored: Partial<InstallerDisplayPreferences> | null,
  change: PreferenceChange<InstallerDisplayPreferences>,
): InstallerDisplayPreferences {
  return changed(displayPreferencesOf(stored), change, DISPLAY_FIELDS);
}

/** Booked dates are the Lagos day at UTC midnight, so the UTC weekday is the Lagos one. */
function worksOnDay(days: readonly string[], scheduledDate: Date): boolean {
  return !days.length || days.includes(DAY_KEYS[scheduledDate.getUTCDay()]);
}

/** "08:00-10:00" as Lagos hours. */
export function slotHours(slot: string): { start: number; end: number } {
  const [start, end] = slot.split('-').map((clock) => Number(clock.slice(0, 2)));
  return { start, end };
}

function worksDuringSlot(slots: readonly string[], booked: InstallationTimeSlot): boolean {
  const window = INSTALLATION_SLOT_HOURS[booked];
  return !slots.length || slots.map(slotHours).some(({ start, end }) => start < window.end && window.start < end);
}

/** Online, and the partner's schedule covers the booked day and part of the slot. */
export function takesBooking(
  installer: { availability: InstallerSetAvailability; schedule?: WorkSchedule | null },
  booking: { scheduledDate: Date; timeSlot: InstallationTimeSlot },
): boolean {
  if (installer.availability !== 'available') return false;
  const { schedule } = installer;
  return !schedule || (worksOnDay(schedule.workingDays, booking.scheduledDate) && worksDuringSlot(schedule.timeSlots, booking.timeSlot));
}

const HOUR_MS = 3_600_000;

/** Within the hour after the partner's last slot today, for an installer online since before it ended. */
export function onlineAfterHours(
  installer: { availability: InstallerSetAvailability; availabilityChangedAt: Date | null; schedule?: WorkSchedule | null },
  now: Date,
): boolean {
  const { schedule, availability, availabilityChangedAt } = installer;
  if (availability !== 'available' || !schedule?.timeSlots.length) return false;
  if (!schedule.workingDays.includes(DAY_KEYS[lagosToday(now).getUTCDay()])) return false;
  const lastHour = Math.max(...schedule.timeSlots.map((slot) => slotHours(slot).end));
  const end = lagosDayBounds(lagosDate(now)).start.getTime() + lastHour * HOUR_MS;
  const since = now.getTime() - end;
  return since >= 0 && since < HOUR_MS && (availabilityChangedAt?.getTime() ?? 0) < end;
}
