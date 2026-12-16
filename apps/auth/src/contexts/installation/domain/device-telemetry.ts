import { GPS_FIX_MAX_AGE_MS } from './device-check';

/** One report from a tracker, as Traccar stored it. */
export type TelemetryReport = {
  at: Date;
  fixTime: Date | null;
  valid: boolean;
  ignition: boolean | null;
  externalPower: boolean | null;
  signal: number | null;
  satellites: number | null;
  iccid: string | null;
  /** The serving cell first, as Traccar's position.network lists them. */
  cells: { mcc: number; mnc: number }[];
};

export type DeviceTelemetry = {
  configured: boolean;
  known: boolean;
  online: boolean;
  lastUpdate: Date | null;
  /** Oldest first. */
  reports: TelemetryReport[];
};

export type Carrier = 'mtn' | 'other' | 'unknown';

export type CarrierRules = { allowedMcc: string; allowedMncs: string[]; iccidPrefix: string; allowedApns: string[] };

export type ExpectedIntervals = { moving: number; parked: number };

export const CARRIER_BLOCK_MESSAGE = 'This tracker is not using a FleetPro MTN SIM, so it has been blocked. Fit an MTN SIM supplied for FleetPro.';

export const REPORTS_JUDGED = 10;
export const MIN_REPORTS_JUDGED = 3;
const INTERVAL_SLACK = 1.5;

const latest = (t: DeviceTelemetry | null) => t?.reports[t.reports.length - 1] ?? null;

/** The network of the latest report that carries a serving cell; unknown while none does. */
export function carrierOf(telemetry: DeviceTelemetry | null, rules: Pick<CarrierRules, 'allowedMcc' | 'allowedMncs'>): { carrier: Carrier; detail: string | null } {
  const real = (c: { mcc: number; mnc: number }) => Number(c.mcc) > 0 && Number(c.mnc) > 0;
  const cell = [...(telemetry?.reports ?? [])].reverse().map((r) => r.cells.find(real)).find(Boolean);
  if (!cell) return { carrier: 'unknown', detail: null };
  const mtn = Number(cell.mcc) === Number(rules.allowedMcc.trim()) && rules.allowedMncs.some((mnc) => Number(mnc.trim()) === Number(cell.mnc));
  return { carrier: mtn ? 'mtn' : 'other', detail: `MCC ${cell.mcc} MNC ${cell.mnc}` };
}

/** The last ICCID a report carried, when it does not start with the MTN issuer prefix. */
export function foreignIccid(telemetry: DeviceTelemetry | null, prefix: string): string | null {
  const iccid = [...(telemetry?.reports ?? [])].reverse().find((r) => r.iccid)?.iccid ?? null;
  return iccid && prefix && !iccid.startsWith(prefix) ? iccid : null;
}

/** The APN a settings reply names, if any. */
export function apnInReply(text: string): string | null {
  const m = /APN\s*[:=,]\s*([^,;#\s]+)/i.exec(text);
  return m ? m[1]!.trim() || null : null;
}

export function apnAllowed(apn: string, allowed: string[]): boolean {
  return allowed.some((a) => a.trim().toLowerCase() === apn.trim().toLowerCase());
}

/** Average seconds between the last reports; null with fewer than two. */
export function observedIntervalSeconds(reports: TelemetryReport[]): number | null {
  const last = reports.slice(-REPORTS_JUDGED);
  if (last.length < 2) return null;
  const span = last[last.length - 1]!.at.getTime() - last[0]!.at.getTime();
  return Math.round(span / 1000 / (last.length - 1));
}

export type TelemetryFacts = {
  reporting: boolean;
  lastReportAt: Date | null;
  gpsFix: boolean;
  ignition: boolean | null;
  externalPower: boolean | null;
  signal: number | null;
  satellites: number | null;
  reports: number;
  observedIntervalSeconds: number | null;
  expectedIntervalSeconds: ExpectedIntervals;
};

/** Reporting means a report within twice the parked interval (ten minutes at least), or Traccar holding a live session. */
export function telemetryFacts(telemetry: DeviceTelemetry | null, expected: ExpectedIntervals, now: Date): TelemetryFacts {
  const last = latest(telemetry);
  const lastReportAt = last?.at ?? null;
  const window = Math.max(expected.parked * 2, 600) * 1000;
  const recent = !!lastReportAt && now.getTime() - lastReportAt.getTime() <= window;
  const fix = [...(telemetry?.reports ?? [])].reverse().find((r) => r.valid && r.fixTime);
  return {
    reporting: recent || (!!telemetry?.online && !!last),
    lastReportAt,
    gpsFix: !!fix?.fixTime && now.getTime() - fix.fixTime.getTime() <= GPS_FIX_MAX_AGE_MS,
    ignition: last?.ignition ?? null,
    externalPower: last?.externalPower ?? null,
    signal: last?.signal ?? null,
    satellites: last?.satellites ?? null,
    reports: Math.min(telemetry?.reports.length ?? 0, REPORTS_JUDGED),
    observedIntervalSeconds: observedIntervalSeconds(telemetry?.reports ?? []),
    expectedIntervalSeconds: expected,
  };
}

/**
 * Passes when the tracker reports to us, is not carrier-blocked, has a fix under 15 minutes old, and over its
 * last reports sends at least as often as its interval plus half (moving while the ignition is on, else parked).
 */
export function judgeTelemetry(facts: TelemetryFacts, carrierBlocked: boolean): { status: 'passed' | 'failed'; reason: string | null } {
  if (!facts.reporting) return { status: 'failed', reason: 'The device is not reporting to FleetPro yet. Check its power, SIM and setup commands' };
  if (carrierBlocked) return { status: 'failed', reason: CARRIER_BLOCK_MESSAGE };
  if (!facts.gpsFix) return { status: 'failed', reason: 'No GPS fix in the last 15 minutes. Make sure the unit can see the sky, then run the check again' };
  if (facts.reports < MIN_REPORTS_JUDGED || facts.observedIntervalSeconds === null) {
    return { status: 'failed', reason: `Waiting for more reports from the device (${facts.reports} of ${MIN_REPORTS_JUDGED}). Run the check again in a few minutes` };
  }
  const moving = facts.ignition === true;
  const expected = moving ? facts.expectedIntervalSeconds.moving : facts.expectedIntervalSeconds.parked;
  if (facts.observedIntervalSeconds > expected * INTERVAL_SLACK) {
    return {
      status: 'failed',
      reason: `The device reports every ${facts.observedIntervalSeconds}s on average but should report at least every ${expected}s ${moving ? 'while the ignition is on' : 'while parked'}. Send the reporting interval command again`,
    };
  }
  return { status: 'passed', reason: null };
}
