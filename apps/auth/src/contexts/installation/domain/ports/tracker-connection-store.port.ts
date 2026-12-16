import type { CommandPurpose } from '@shared/devices';
import type { ModelSetupOverrides } from '@auth/installation/domain/platform-values';
import type { TrackerConnection } from '@auth/installation/domain/tracker-connection';

/** A model's command to point the tracker at a server, and the partner whose model it is. */
export type ServerSetupTemplate = {
  fleetDeviceId: string;
  manufacturer: string;
  model: string;
  partnerId: string | null;
  serverSetup: string | null;
  /** A settings_read or apn command, sent once over data to learn the APN. */
  settingsRead: string | null;
  /** The catalogue model's setup values, so a move sends what the installer sent. */
  overrides: ModelSetupOverrides;
};

/** One command of a purpose from the tracker's model; command is null when the model has none. */
export type ModelCommand = Omit<ServerSetupTemplate, 'serverSetup' | 'settingsRead'> & { command: string | null };

export interface TrackerConnectionStore {
  get(imei: string): Promise<TrackerConnection | null>;
  /**
   * Saves the latest connection; marks the tracker moved the first time it is seen on a pool port. A moved tracker
   * seen on an enrolment port again starts its move afresh.
   */
  recordConnection(imei: string, port: number, at: Date, onPermanentPort: boolean): Promise<TrackerConnection>;
  /** Sets the given fields, adding the row when the tracker has none yet. */
  patch(imei: string, fields: Partial<Omit<TrackerConnection, 'imei'>>): Promise<void>;
  /** Trackers on an enrolment port and not moved, seen (or, never seen, sent a move) since `since`. */
  unmoved(since: Date, limit: number): Promise<TrackerConnection[]>;
  /** True for the one caller that blocks the tracker: not blocked already, and not cleared by staff for this reason. */
  claimBlock(imei: string, reason: string, now: Date): Promise<boolean>;
  /** True for the one caller that sends the APN probe. */
  claimApnProbe(imei: string, now: Date): Promise<boolean>;
  /** Trackers probed for their APN since `since` that have not reported one. */
  awaitingApn(since: Date, limit: number): Promise<TrackerConnection[]>;
  serverSetupFor(imei: string): Promise<ServerSetupTemplate | null>;
  /** Null when no fleet device has this IMEI. */
  commandFor(imei: string, purpose: CommandPurpose): Promise<ModelCommand | null>;
}

export const TRACKER_CONNECTION_STORE = Symbol('TRACKER_CONNECTION_STORE');
