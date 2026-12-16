export type DeviceReply = { text: string; at: Date };

export type DeviceLinkState = {
  /** False when the tracking server isn't configured, so no live check can run. */
  configured: boolean;
  online: boolean;
  gpsFix: { valid: boolean; fixTime: Date | null } | null;
  replies: DeviceReply[];
};

/** Queued: the tracker had no live session, so the server holds the command until its next report. */
export type DeviceLinkSend = { sent: boolean; queued?: boolean; reason: string | null };

/** The tracker's live GPRS session on the tracking server: its state, and commands sent over it. */
export interface DeviceLink {
  /** Null when the tracking server could not be asked. */
  state(imei: string, since?: Date | null): Promise<DeviceLinkState | null>;
  send(imei: string, command: string): Promise<DeviceLinkSend>;
}

export const DEVICE_LINK = Symbol('DEVICE_LINK');
