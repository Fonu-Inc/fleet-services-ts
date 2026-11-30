import type { InstallationVehicle } from '../installation-order.repository';

export type VerificationStartOutcome = 'started' | 'skipped' | 'refused' | 'missing';

export type VerificationStart = { deviceId: string; outcome: VerificationStartOutcome; reason?: string };

export type InstalledUnit = { deviceId: string; vehicle: InstallationVehicle };

export interface InstallationFleet {
  /** Skips devices already waiting or verified. Null when fleet could not be asked. */
  beginVerification(tenantId: string, deviceIds: string[], reconcile?: boolean): Promise<VerificationStart[] | null>;
  /** Idempotent per registration. Throws FleetDeviceRefusedError or FleetUnavailableError. */
  handOver(tenantId: string, unit: InstalledUnit): Promise<void>;
  /** Moves a stock setup request on as its job progresses; a repeat succeeds. Throws when fleet refuses or cannot be reached. */
  advanceSetupRequest(tenantId: string, requestId: string, step: SetupRequestStep, note: string): Promise<void>;
}

export type SetupRequestStep = 'installation-started' | 'completed';

export const INSTALLATION_FLEET = Symbol('INSTALLATION_FLEET');
