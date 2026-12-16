/** A unit's setup check, judged from its telemetry only. The read-back types stay so older check rows still read. */

export type GprsSettings = {
  gprsOn: boolean | null;
  apn: string | null;
  serverMode: number | null;
  host: string | null;
  port: number | null;
};

export type ExpectedSettings = { host: string | null; port: number | null; apn: string | null; enrollingPorts?: number[] };

export type SettingMismatch = { field: 'gprs' | 'server host' | 'server port' | 'apn'; actual: string | null; expected: string };

export type DeviceCheckStatus = 'running' | 'passed' | 'failed' | 'skipped';

/** A fix older than this does not show the unit can see the sky where it is fitted. */
export const GPS_FIX_MAX_AGE_MS = 15 * 60_000;

const MISMATCH_MESSAGES: Record<SettingMismatch['field'], string> = {
  gprs: 'GPRS is off on the device',
  'server host': "Server address doesn't match",
  'server port': "Server port doesn't match",
  apn: "APN doesn't match",
};

/** What an installer is told about a mismatch on an older check: never the values, which would show the server. */
export function mismatchMessage(mismatch: SettingMismatch): string {
  return MISMATCH_MESSAGES[mismatch.field];
}

export function hasRecentFix(fix: { valid: boolean; fixTime: Date | null } | null, now: Date): boolean {
  return Boolean(fix?.valid && fix.fixTime && now.getTime() - fix.fixTime.getTime() <= GPS_FIX_MAX_AGE_MS);
}

/** The Messages link that opens the installer's own phone with the SIM number and command filled in. */
export function smsUri(simNumber: string, command: string): string {
  return `sms:${simNumber}?body=${encodeURIComponent(command)}`;
}
