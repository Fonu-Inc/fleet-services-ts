import { describe, expect, it } from 'vitest';
import {
  canMove, DEVICE_ORDER_STATES, DEVICE_ORDER_TRANSITIONS, moveForCharge, reservationEndsAt, type DeviceOrderState,
} from '../../../apps/auth/src/contexts/device-orders/domain/device-order-state';
import { availableAt, fits, planAllocation, type SupplierStock } from '../../../apps/auth/src/contexts/device-orders/domain/stock-feasibility';

const ALLOWED: [DeviceOrderState, DeviceOrderState][] = [
  ['reserved', 'paying'], ['reserved', 'paid'], ['reserved', 'failed'], ['reserved', 'expired'],
  ['paying', 'paid'], ['paying', 'failed'], ['paying', 'expired'],
  ['paid', 'allocated'], ['paid', 'choosing'], ['paid', 'refunding'],
  ['failed', 'paid_late'], ['expired', 'paid_late'],
  ['paid_late', 'allocated'], ['paid_late', 'choosing'], ['paid_late', 'refunding'], ['choosing', 'allocated'],
  ['refunding', 'refunded'],
];

describe('device order state machine', () => {
  const pairs = DEVICE_ORDER_STATES.flatMap((from) => DEVICE_ORDER_STATES.map((to) => [from, to] as const));
  it.each(pairs)('%s -> %s is allowed only when the plan lists it', (from, to) => {
    expect(canMove(from, to)).toBe(ALLOWED.some(([f, t]) => f === from && t === to));
  });

  it('has no way out of allocated or refunded', () => {
    expect(DEVICE_ORDER_TRANSITIONS.allocated).toEqual([]);
    expect(DEVICE_ORDER_TRANSITIONS.refunded).toEqual([]);
  });

  it('reserves for 15 minutes, and an hour from the reservation once paying', () => {
    const at = new Date('2026-12-29T10:00:00Z');
    expect(reservationEndsAt('reserved', at)?.toISOString()).toBe('2026-12-29T10:15:00.000Z');
    expect(reservationEndsAt('paying', at)?.toISOString()).toBe('2026-12-29T11:00:00.000Z');
    expect(reservationEndsAt('paid', at)).toBeNull();
  });

  it('maps provider reports to moves, and repeats to nothing', () => {
    expect(moveForCharge('reserved', 'in_progress')).toBe('paying');
    expect(moveForCharge('paying', 'in_progress')).toBeNull();
    expect(moveForCharge('reserved', 'paid')).toBe('paid');
    expect(moveForCharge('paying', 'paid')).toBe('paid');
    expect(moveForCharge('expired', 'paid')).toBe('paid_late');
    expect(moveForCharge('failed', 'paid')).toBe('paid_late');
    expect(moveForCharge('paid', 'paid')).toBeNull();
    expect(moveForCharge('allocated', 'paid')).toBeNull();
    expect(moveForCharge('refunding', 'paid')).toBeNull();
    expect(moveForCharge('choosing', 'paid')).toBeNull();
    expect(moveForCharge('paying', 'cancelled')).toBe('failed');
    expect(moveForCharge('paid', 'failed')).toBeNull();
    expect(moveForCharge('reserved', 'not_started')).toBeNull();
  });
});

describe('stock feasibility', () => {
  const platform = (free: number): SupplierStock => ({ partnerId: null, free, states: null });
  const partner = (id: string, free: number, states: string[]): SupplierStock => ({ partnerId: id, free, states });

  it('counts only units a pickup can use, minus what others hold', () => {
    const s = [partner('lagos', 3, ['lagos']), platform(1)];
    expect(availableAt(s, [], 'Lagos')).toBe(4);
    expect(availableAt(s, [], 'Kano')).toBe(1);
    expect(availableAt(s, [{ place: 'Kano', quantity: 1 }], 'Lagos')).toBe(3);
    expect(availableAt(s, [{ place: 'Lagos', quantity: 3 }], 'Kano')).toBe(1);
    expect(availableAt(s, [{ place: 'Lagos', quantity: 4 }], 'Kano')).toBe(0);
  });

  it('never promises the same unit to two places', () => {
    const s = [partner('lagos', 1, ['lagos']), platform(1)];
    expect(fits(s, [{ place: 'Kano', quantity: 1 }, { place: 'Lagos', quantity: 1 }])).toBe(true);
    expect(fits(s, [{ place: 'Kano', quantity: 2 }])).toBe(false);
  });

  it('allocates from the preferred partner but leaves what another reservation needs', () => {
    const s = [partner('lagos', 2, ['lagos']), platform(1)];
    const plan = planAllocation(s, [{ place: 'Kano', quantity: 1 }], { place: 'Lagos', quantity: 2 });
    expect([...plan!]).toEqual([['lagos', 2]]);
    const tight = planAllocation([partner('lagos', 1, ['lagos']), platform(1)], [{ place: 'Kano', quantity: 1 }], { place: 'Lagos', quantity: 2 });
    expect(tight).toBeNull();
  });
});
