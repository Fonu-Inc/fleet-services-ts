import type { Carrier } from './device-telemetry';

/** The latest connection the host proxy saw for a tracker, its move to the pool port, and its carrier state. */
export type TrackerConnection = {
  imei: string;
  port: number | null;
  at: Date | null;
  onPermanentPort: boolean | null;
  movedAt: Date | null;
  moveAttempts: number;
  lastMoveAt: Date | null;
  moveError: string | null;
  moveAlertedAt: Date | null;
  carrier: Carrier | null;
  carrierDetail: string | null;
  carrierCheckedAt: Date | null;
  carrierBlockedAt: Date | null;
  carrierBlockReason: string | null;
  carrierBlockClearedBy: string | null;
  carrierBlockClearedAt: Date | null;
  /** The reason of the block staff cleared; the same evidence does not block again, new evidence does. */
  carrierBlockClearedReason: string | null;
  apnProbeSentAt: Date | null;
  apnReported: string | null;
};

export const MOVE_RESEND_MS = 30 * 60_000;
export const MAX_MOVE_ATTEMPTS = 6;
/** How long after the probe a settings reply is still looked for. */
export const APN_PROBE_WINDOW_MS = 24 * 3_600_000;

export function emptyConnection(imei: string): TrackerConnection {
  return {
    imei, port: null, at: null, onPermanentPort: null, movedAt: null, moveAttempts: 0, lastMoveAt: null, moveError: null,
    moveAlertedAt: null, carrier: null, carrierDetail: null, carrierCheckedAt: null, carrierBlockedAt: null,
    carrierBlockReason: null, carrierBlockClearedBy: null, carrierBlockClearedAt: null, carrierBlockClearedReason: null, apnProbeSentAt: null, apnReported: null,
  };
}

/** A tracker still on an enrolment port gets the move command, then again every 30 minutes, six times in all. */
export function moveDue(c: TrackerConnection, now: Date): boolean {
  if (c.onPermanentPort !== false || c.movedAt) return false;
  if (c.moveAttempts >= MAX_MOVE_ATTEMPTS) return false;
  return !c.lastMoveAt || now.getTime() - c.lastMoveAt.getTime() >= MOVE_RESEND_MS;
}

/** After the last send has had its 30 minutes and the tracker is still not on its pool port, staff are alerted once. */
export function moveAlertDue(c: TrackerConnection, now: Date): boolean {
  return c.onPermanentPort === false && !c.movedAt && !c.moveAlertedAt && c.moveAttempts >= MAX_MOVE_ATTEMPTS
    && !!c.lastMoveAt && now.getTime() - c.lastMoveAt.getTime() >= MOVE_RESEND_MS;
}

export function carrierBlocked(c: TrackerConnection | null): boolean {
  return !!c?.carrierBlockedAt;
}

/** Staff cleared a block for this same reason, so it does not block again. */
export function blockCleared(c: TrackerConnection | null, reason: string): boolean {
  return !!c?.carrierBlockClearedAt && !c.carrierBlockedAt && c.carrierBlockClearedReason === reason;
}

/** Fields reset when a tracker that was moved turns up on an enrolment port again (re-fitted or reset). */
export const MOVE_RESET = { movedAt: null, moveAttempts: 0, lastMoveAt: null, moveAlertedAt: null, moveError: null } as const;

export function connectionView(c: TrackerConnection | null) {
  return {
    connection: c?.at ? { port: c.port, at: c.at.toISOString(), onPermanentPort: c.onPermanentPort } : null,
    move: c ? {
      movedAt: c.movedAt?.toISOString() ?? null, attempts: c.moveAttempts, lastAttemptAt: c.lastMoveAt?.toISOString() ?? null,
      error: c.moveError, alertedAt: c.moveAlertedAt?.toISOString() ?? null,
    } : null,
    carrier: c ? {
      carrier: c.carrier, detail: c.carrierDetail, checkedAt: c.carrierCheckedAt?.toISOString() ?? null,
      blocked: !!c.carrierBlockedAt, blockedAt: c.carrierBlockedAt?.toISOString() ?? null, reason: c.carrierBlockReason,
      clearedBy: c.carrierBlockClearedBy, clearedAt: c.carrierBlockClearedAt?.toISOString() ?? null, clearedReason: c.carrierBlockClearedReason,
      apnProbeSentAt: c.apnProbeSentAt?.toISOString() ?? null, apnReported: c.apnReported,
    } : null,
  };
}
