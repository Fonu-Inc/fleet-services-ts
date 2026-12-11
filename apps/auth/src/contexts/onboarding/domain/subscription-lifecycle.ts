import { addDaysToDate } from './invoice-dates';
import { computeTiming, daysBetween, type StageTiming } from './enforcement-stage';

export const REMINDER_OFFSETS = [14, 7, 3, 1] as const;
export const SMS_REMINDER_OFFSETS: readonly number[] = [7, 1];
/** Days after period end the tenant has to pay before being demoted. */
export const LICENCE_GRACE_DAYS = 7;
/** Days a tenant has to accept a price increase before being demoted. */
export const PRICE_ACCEPT_DAYS = 7;
export const PRICE_DEMOTION_REASON = 'Price change not accepted';

export type SubscriptionNoticeKind =
  | 'renew_reminder'
  | 'renew_sms'
  | 'auto_renew_fail'
  | 'licence_receipt'
  | 'price_increase'
  | 'price_demoted';

/** The reminder bucket for today, catching up a missed day; null outside the 14-day window or after the end. */
export function reminderOffset(periodEnd: string, today: string): number | null {
  const daysLeft = daysBetween(today, periodEnd);
  if (daysLeft < 1 || daysLeft > REMINDER_OFFSETS[0]) return null;
  return [...REMINDER_OFFSETS].reverse().find((offset) => daysLeft <= offset) ?? null;
}

export function autoRenewDue(dueDate: string, today: string): boolean {
  return today >= dueDate;
}

export function expiryTiming(dueDate: string, today: string): StageTiming {
  return computeTiming(dueDate, LICENCE_GRACE_DAYS, today);
}

export function priceAcceptDeadline(today: string): string {
  return addDaysToDate(today, PRICE_ACCEPT_DAYS);
}

export function priceAcceptOverdue(deadline: string, today: string): boolean {
  return today > deadline;
}

/** An increase over what the tenant agreed to needs acceptance; anything else applies at once. */
export function priceChangeAction(agreedNgn: number, newNgn: number): 'needs_acceptance' | 'apply' {
  return newNgn > agreedNgn ? 'needs_acceptance' : 'apply';
}

const normalizeName = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

/** The typed signature must be a real name and, when we know the user's full name, match it. */
export function signerNameAccepted(typed: unknown, fullName: string | null): typed is string {
  if (typeof typed !== 'string' || normalizeName(typed).length < 2) return false;
  return !fullName || normalizeName(typed) === normalizeName(fullName);
}
