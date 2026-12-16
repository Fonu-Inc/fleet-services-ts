/** How the platform judges a tracker's setup: its GPRSSET# read-back, a GPS fix, and replies matched to commands. */

export type GprsSettings = {
  gprsOn: boolean | null;
  apn: string | null;
  serverMode: number | null;
  host: string | null;
  port: number | null;
};

/** enrollingPorts: enrolment ports a tracker may still be on before the check moves it to `port`. */
export type ExpectedSettings = { host: string | null; port: number | null; apn: string | null; enrollingPorts?: number[] };

export type SettingMismatch = { field: 'gprs' | 'server host' | 'server port' | 'apn'; actual: string | null; expected: string };

export type DeviceCheckStatus = 'running' | 'passed' | 'failed' | 'skipped';

/** A reply this long after the command, or later, belongs to something else. */
export const REPLY_WINDOW_MS = 60_000;
/** A queued command reaches the tracker with its next report, which GT06 units send every few minutes. */
export const QUEUED_REPLY_WINDOW_MS = 5 * 60_000;
/** Stored on a GPRS send the tracking server queued, so its reply gets the longer window. */
export const QUEUED_NOTE = 'Queued on the tracking server until the device next reports';

export function replyWindowMs(send: { error: string | null }): number {
  return send.error === QUEUED_NOTE ? QUEUED_REPLY_WINDOW_MS : REPLY_WINDOW_MS;
}
/** A fix older than this does not show the unit can see the sky where it is fitted. */
export const GPS_FIX_MAX_AGE_MS = 15 * 60_000;

/** Reads GPRS state, APN and server from a GPRSSET# reply; missing parts stay null so firmware variants still parse. */
export function parseGprsSettings(reply: string): GprsSettings {
  const gprs = /GPRS\s*[,:]\s*(ON|OFF)\b/i.exec(reply);
  const apn = /APN\s*:\s*([^,;]*)/i.exec(reply);
  const server = /SERVER\s*,\s*(\d)\s*,\s*([^,;]+?)\s*,\s*(\d{1,5})/i.exec(reply);
  return {
    gprsOn: gprs ? gprs[1]!.toUpperCase() === 'ON' : null,
    apn: apn ? apn[1]!.trim() || null : null,
    serverMode: server ? Number(server[1]) : null,
    host: server ? server[2]!.trim() : null,
    port: server ? Number(server[3]) : null,
  };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What differs from the expected setup; fields with no expected value are not judged. */
export function compareSettings(actual: GprsSettings, expected: ExpectedSettings): SettingMismatch[] {
  const out: SettingMismatch[] = [];
  if (actual.gprsOn === false) out.push({ field: 'gprs', actual: 'OFF', expected: 'ON' });
  if (expected.host && (!actual.host || !same(actual.host, expected.host))) {
    out.push({ field: 'server host', actual: actual.host, expected: expected.host });
  }
  if (expected.port && actual.port !== expected.port) {
    out.push({ field: 'server port', actual: actual.port === null ? null : String(actual.port), expected: String(expected.port) });
  }
  if (expected.apn && (!actual.apn || !same(actual.apn, expected.apn))) {
    out.push({ field: 'apn', actual: actual.apn, expected: expected.apn });
  }
  return out;
}

const MISMATCH_MESSAGES: Record<SettingMismatch['field'], string> = {
  gprs: 'GPRS is off on the device',
  'server host': "Server address doesn't match",
  'server port': "Server port doesn't match",
  apn: "APN doesn't match",
};

export const STILL_ENROLLING = 'The device is still moving to its permanent server port. Run the check again in a few minutes';

/** The tracker is still on an enrolment port: expected before the check corrects it, not a wrong setting. */
export function stillEnrolling(mismatch: SettingMismatch, expected?: ExpectedSettings | null): boolean {
  return mismatch.field === 'server port' && mismatch.actual !== null && !!expected?.enrollingPorts?.includes(Number(mismatch.actual));
}

/** What an installer is told about a mismatch: never the values, which would show the server. */
export function mismatchMessage(mismatch: SettingMismatch, expected?: ExpectedSettings | null): string {
  return stillEnrolling(mismatch, expected) ? STILL_ENROLLING : MISMATCH_MESSAGES[mismatch.field];
}

/** The APN a partner's saved APN command sets, when it is literal rather than a placeholder. */
export function expectedApn(commands: { command: string }[]): string | null {
  for (const { command } of commands) {
    const m = /^\s*APN\s*,\s*([^,#{}]+)/i.exec(command);
    if (m) return m[1]!.trim() || null;
  }
  return null;
}

export function serverCommand(host: string, port: number): string {
  const mode = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? 0 : 1;
  return `SERVER,${mode},${host},${port},0#`;
}

/** The first reply that arrived after the command was sent and inside the reply window. */
export function matchReply<T extends { at: Date }>(sentAt: Date, replies: T[], windowMs = REPLY_WINDOW_MS): T | null {
  const start = sentAt.getTime() - 2_000;
  return replies.find((r) => r.at.getTime() >= start && r.at.getTime() <= sentAt.getTime() + windowMs) ?? null;
}

export function hasRecentFix(fix: { valid: boolean; fixTime: Date | null } | null, now: Date): boolean {
  return Boolean(fix?.valid && fix.fixTime && now.getTime() - fix.fixTime.getTime() <= GPS_FIX_MAX_AGE_MS);
}

export type CheckFacts = {
  online: boolean;
  readBack: GprsSettings | null;
  mismatches: SettingMismatch[];
  expectedKnown: boolean;
  gpsFix: boolean;
  expected?: ExpectedSettings | null;
};

/** Passed only when the device is online, its read-back matches what we expect (when we know it), and it has a fix. */
export function judge(facts: CheckFacts): { status: 'passed' | 'failed'; reason: string | null } {
  if (!facts.online) return { status: 'failed', reason: 'The device is not connected to the tracking server' };
  if (facts.expectedKnown && !facts.readBack) return { status: 'failed', reason: 'The device did not answer the settings check' };
  if (facts.mismatches.length) {
    const first = facts.mismatches.find((m) => !stillEnrolling(m, facts.expected)) ?? facts.mismatches[0]!;
    return { status: 'failed', reason: mismatchMessage(first, facts.expected) };
  }
  if (!facts.gpsFix) return { status: 'failed', reason: 'No GPS fix yet. Make sure the unit can see the sky, then run the check again' };
  return { status: 'passed', reason: null };
}

/** The Messages link that opens the installer's own phone with the SIM number and command filled in. */
export function smsUri(simNumber: string, command: string): string {
  return `sms:${simNumber}?body=${encodeURIComponent(command)}`;
}

/** Over GPRS when the tracker is connected, so the platform sees the reply; else the installer's own phone sends the SMS. */
export function chooseTransport(state: { configured: boolean; online: boolean } | null): 'gprs' | 'installer_phone' {
  return state?.configured && state.online ? 'gprs' : 'installer_phone';
}
