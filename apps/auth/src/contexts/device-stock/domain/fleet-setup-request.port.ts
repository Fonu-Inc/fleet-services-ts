import type { DeviceSetupRequestCharges } from '@shared/devices';

export type SetupRequestRef = { id: string; tenantId: string };
/** A paid, allocated device order that fleet records as a request ready for installation. */
export type PaidOrderRecord = {
  tenantId: string; organisationName: string | null; requestingEmail: string | null; manufacturer: string; model: string;
  quantity: number; pickupLocationId: string | null; state: string | null; note: string;
};
export type SetupRequestDecision = {
  status: 'awaiting_payment' | 'rejected';
  decidedBy: string;
  reason: string | null;
  charges: DeviceSetupRequestCharges | null;
  note: string | null;
};

/**
 * Fleet owns setup request status; auth asks it to change. A change to the
 * status the request already has succeeds. Throws ConflictException when fleet
 * refuses the transition, and ServiceUnavailableException when it cannot be reached.
 */
export interface FleetSetupRequestPort {
  decide(ref: SetupRequestRef, decision: SetupRequestDecision): Promise<void>;
  startInstallation(ref: SetupRequestRef, installerId: string | null, note: string | null): Promise<void>;
  confirmPayment(ref: SetupRequestRef, note: string): Promise<void>;
  completeInstallation(ref: SetupRequestRef, note: string | null): Promise<void>;
  recordPaidOrder(ref: SetupRequestRef, order: PaidOrderRecord): Promise<void>;
}

export const FLEET_SETUP_REQUEST_PORT = Symbol('FLEET_SETUP_REQUEST_PORT');
