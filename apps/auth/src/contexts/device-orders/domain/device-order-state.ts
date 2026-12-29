export const DEVICE_ORDER_STATES = [
  'reserved', 'paying', 'paid', 'allocated', 'failed', 'expired', 'paid_late', 'refunding', 'refunded', 'choosing',
] as const;
export type DeviceOrderState = typeof DEVICE_ORDER_STATES[number];

/**
 * The only moves an order can make; the database trigger (Migration20270106000000) holds the same list.
 * A paid order whose trackers ran out goes to choosing and keeps its payment until the customer picks again.
 * Refunds are only for a payment of the wrong amount.
 */
export const DEVICE_ORDER_TRANSITIONS: Readonly<Record<DeviceOrderState, readonly DeviceOrderState[]>> = {
  reserved: ['paying', 'paid', 'failed', 'expired'],
  paying: ['paid', 'failed', 'expired'],
  paid: ['allocated', 'choosing', 'refunding'],
  failed: ['paid_late'],
  expired: ['paid_late'],
  paid_late: ['allocated', 'choosing', 'refunding'],
  refunding: ['refunded'],
  choosing: ['allocated'],
  allocated: [],
  refunded: [],
};

/** States whose quantity is still counted against free stock. */
export const RESERVING_STATES: readonly DeviceOrderState[] = ['reserved', 'paying', 'paid', 'paid_late'];

export const RESERVATION_MINUTES = 15;
export const PAYMENT_WINDOW_MINUTES = 60;

export function canMove(from: DeviceOrderState, to: DeviceOrderState): boolean {
  return DEVICE_ORDER_TRANSITIONS[from].includes(to);
}

export class IllegalOrderMoveError extends Error {
  readonly code = 'ILLEGAL_ORDER_MOVE';
  constructor(readonly from: DeviceOrderState, readonly to: DeviceOrderState) {
    super(`An order cannot move from ${from} to ${to}.`);
  }
}

/** When a reserved or paying order stops holding stock: 15 minutes reserved, an hour once payment is in progress. */
export function reservationEndsAt(state: DeviceOrderState, reservedAt: Date): Date | null {
  if (state === 'reserved') return new Date(reservedAt.getTime() + RESERVATION_MINUTES * 60_000);
  if (state === 'paying') return new Date(reservedAt.getTime() + PAYMENT_WINDOW_MINUTES * 60_000);
  return null;
}

/** Where the provider says a charge stands, in the platform's own words. */
export type ChargeState = 'not_started' | 'in_progress' | 'paid' | 'failed' | 'cancelled';

/** The move a provider report asks for, or null when it changes nothing. */
export function moveForCharge(state: DeviceOrderState, charge: ChargeState): DeviceOrderState | null {
  if (charge === 'paid') {
    if (state === 'reserved' || state === 'paying') return 'paid';
    if (state === 'failed' || state === 'expired') return 'paid_late';
    return null;
  }
  if (charge === 'failed' || charge === 'cancelled') return state === 'reserved' || state === 'paying' ? 'failed' : null;
  if (charge === 'in_progress') return state === 'reserved' ? 'paying' : null;
  return null;
}
