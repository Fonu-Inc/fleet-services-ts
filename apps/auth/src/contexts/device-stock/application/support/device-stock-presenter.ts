import type { StockOffer, WaitlistRow } from '../../infrastructure/persistence/device-stock-waitlist.repository';

export const kobo = (n: number | string | null) => Number(n ?? 0);
export function waitlistStatus(r: Pick<WaitlistRow, 'ready' | 'fallback_ready' | 'opted_out_at' | 'assigned' | 'requested' | 'offered' | 'payment_pending'>) {
  if (r.fallback_ready) return 'Auto-assignment failed';
  if (r.ready) return 'Paid, assigning devices';
  if (r.opted_out_at) return 'Opted out';
  if (r.assigned >= r.requested) return 'Fulfilled';
  if (r.payment_pending) return 'Payment pending';
  if (r.offered) return 'Stock offered';
  if (r.assigned) return 'Partially fulfilled';
  return 'Waiting for stock';
}
export function presentWaitlistRow(row: WaitlistRow) {
  const requested = row.requested - row.replaced;
  return {
    id: row.id, reference: row.reference, organisation: row.organisation, organisationEmail: row.email || null, model: row.model, manufacturer: row.manufacturer,
    requested, offered: row.offered, paid: row.paid, assigned: row.assigned, ready: row.ready, waiting: row.waiting,
    manualAssignmentRequired: row.fallback_ready > 0, joinedAt: row.joined_at, emailStatus: row.email_status, optedOut: !!row.opted_out_at, status: waitlistStatus({ ...row, requested }),
    partners: row.partners ?? [], supplier: row.supplier ?? null,
  };
}
export function presentOffer(o: StockOffer) {
  return {
    id: o.id, quantity: o.quantity, state: o.state, initialCheckout: o.initial_checkout, amountKobo: o.amount_kobo == null ? null : kobo(o.amount_kobo),
    createdAt: o.created_at, paidAt: o.paid_at, emailStatus: o.email_status, emailError: o.email_error
  };
}
