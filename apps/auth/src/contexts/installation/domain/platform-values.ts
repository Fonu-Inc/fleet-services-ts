import type { SetupValues } from './device-command';

export type NumericSetupKey = 'interval_moving' | 'interval_parked' | 'heartbeat_minutes';
export type PlatformValueKey = NumericSetupKey | 'apn';

export type ValueRange = { recommended: number; min: number; max: number; unit: 'seconds' | 'minutes' };
export type SetupRanges = Record<NumericSetupKey, ValueRange>;

/** A catalogue model's own values; null keeps the platform default. */
export type ModelSetupOverrides = {
  intervalMovingSeconds: number | null;
  intervalParkedSeconds: number | null;
  heartbeatMinutes: number | null;
  apn: string | null;
};

export const NO_OVERRIDES: ModelSetupOverrides = { intervalMovingSeconds: null, intervalParkedSeconds: null, heartbeatMinutes: null, apn: null };

export const PLATFORM_VALUE_KEYS: PlatformValueKey[] = ['interval_moving', 'interval_parked', 'heartbeat_minutes', 'apn'];

export const PLATFORM_VALUE_LABELS: Record<PlatformValueKey, string> = {
  interval_moving: 'Reporting interval while moving',
  interval_parked: 'Reporting interval while parked',
  heartbeat_minutes: 'Heartbeat',
  apn: 'APN',
};

const OVERRIDE_FIELD: Record<PlatformValueKey, keyof ModelSetupOverrides> = {
  interval_moving: 'intervalMovingSeconds',
  interval_parked: 'intervalParkedSeconds',
  heartbeat_minutes: 'heartbeatMinutes',
  apn: 'apn',
};

export type PlatformValue = {
  key: PlatformValueKey;
  label: string;
  unit: 'seconds' | 'minutes' | null;
  value: number | string | null;
  recommended: number | string | null;
  min: number | null;
  max: number | null;
  overridden: boolean;
};

export function isPlatformValueKey(value: unknown): value is PlatformValueKey {
  return typeof value === 'string' && (PLATFORM_VALUE_KEYS as string[]).includes(value);
}

/** Every value the platform fills into setup commands for a model, with the advised value and range. */
export function platformValues(ranges: SetupRanges, defaultApn: string | null, overrides: ModelSetupOverrides = NO_OVERRIDES): PlatformValue[] {
  return PLATFORM_VALUE_KEYS.map((key) => {
    const own = overrides[OVERRIDE_FIELD[key]];
    const overridden = own !== null && own !== undefined && own !== '';
    if (key === 'apn') {
      return { key, label: PLATFORM_VALUE_LABELS.apn, unit: null, value: overridden ? own : defaultApn || null, recommended: defaultApn || null, min: null, max: null, overridden };
    }
    const r = ranges[key];
    return { key, label: PLATFORM_VALUE_LABELS[key], unit: r.unit, value: overridden ? Number(own) : r.recommended, recommended: r.recommended, min: r.min, max: r.max, overridden };
  });
}

export function resolveSetupValues(ranges: SetupRanges, defaultApn: string | null, overrides: ModelSetupOverrides = NO_OVERRIDES): SetupValues {
  return {
    intervalMovingSeconds: overrides.intervalMovingSeconds ?? ranges.interval_moving.recommended,
    intervalParkedSeconds: overrides.intervalParkedSeconds ?? ranges.interval_parked.recommended,
    heartbeatMinutes: overrides.heartbeatMinutes ?? ranges.heartbeat_minutes.recommended,
    apn: overrides.apn || defaultApn || null,
  };
}

/** Why an override is refused, or null when it is within the allowed range. */
export function overrideProblem(key: NumericSetupKey, value: number, ranges: SetupRanges): string | null {
  const r = ranges[key];
  if (Number.isInteger(value) && value >= r.min && value <= r.max) return null;
  return `Use between ${r.min} and ${r.max} ${r.unit}; we recommend ${r.recommended}`;
}

const APN_VALUE = /^[A-Za-z0-9][A-Za-z0-9.\-_]{0,99}$/;

export function apnProblem(value: string): string | null {
  return APN_VALUE.test(value) ? null : 'Enter an APN of letters, digits, dots and dashes';
}

export function overrideField(key: PlatformValueKey): keyof ModelSetupOverrides {
  return OVERRIDE_FIELD[key];
}

export type StepValue = { key: PlatformValueKey; label: string; unit: 'seconds' | 'minutes' | null; value: number | string };

const PLACEHOLDER = /\{([a-z0-9_]+)\}/gi;

/** The platform values a command fills in, for the screen to say what the step sets. Never server, port or password. */
export function stepValues(command: string, values: SetupValues | null | undefined, ranges?: SetupRanges): StepValue[] {
  if (!values) return [];
  const seen = new Set<PlatformValueKey>();
  for (const m of command.matchAll(PLACEHOLDER)) {
    const key = m[1]!.toLowerCase();
    if (isPlatformValueKey(key)) seen.add(key);
  }
  const of: Record<PlatformValueKey, number | string | null> = {
    interval_moving: values.intervalMovingSeconds,
    interval_parked: values.intervalParkedSeconds,
    heartbeat_minutes: values.heartbeatMinutes,
    apn: values.apn,
  };
  const unitOf = (key: PlatformValueKey) => (key === 'apn' ? null : ranges?.[key].unit ?? (key === 'heartbeat_minutes' ? 'minutes' : 'seconds'));
  return PLATFORM_VALUE_KEYS.filter((k) => seen.has(k) && of[k] !== null).map((key) => ({ key, label: PLATFORM_VALUE_LABELS[key], unit: unitOf(key), value: of[key]! }));
}
