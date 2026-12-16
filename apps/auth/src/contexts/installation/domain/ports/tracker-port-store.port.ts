import type { TrackerPortSettings } from '@auth/installation/domain/tracker-ports';

export interface TrackerPortStore {
  /** Null when the settings row is missing or the store is off (in-memory runs). */
  settings(): Promise<TrackerPortSettings | null>;
  /** Saves a rotation only if nobody rotated since `seenRotatedAt`. False when someone did. */
  saveRotation(next: TrackerPortSettings, seenRotatedAt: Date | null): Promise<boolean>;
  /** The device's pool port; assigns the least-used one the first time, or again when its port left the pool. */
  assignPoolPort(fleetDeviceId: string, imei: string | null, poolPorts: number[]): Promise<number | null>;
  poolUsage(): Promise<{ port: number; devices: number }[]>;
  /** The fleet device with this IMEI, from fleet's table. */
  fleetDeviceByImei(imei: string): Promise<string | null>;
  /** Ports that trackers not yet moved to their pool port were last seen on, recently enough to still matter. */
  unmovedPorts?(since: Date): Promise<number[]>;
}

export const TRACKER_PORT_STORE = Symbol('TRACKER_PORT_STORE');
