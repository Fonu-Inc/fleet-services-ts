import type { StoredDeviceSetupRequest } from '../../../device-setup-request.repository';

export const AUTO_SETTLED_PAYMENT_NOTE = 'payment auto-approved';
export const CONFIRMED_PAYMENT_NOTE = 'Payment confirmed by platform admin';

/** Legacy approvals could move into installation without a payment. */
export function hasUnconfirmedAutoPayment(request: StoredDeviceSetupRequest): boolean {
  if (request.status !== 'ready_for_installation') return false;
  const lastReady = [...request.timeline].reverse().find((entry) => entry.status === 'ready_for_installation');
  return lastReady?.note === AUTO_SETTLED_PAYMENT_NOTE;
}
