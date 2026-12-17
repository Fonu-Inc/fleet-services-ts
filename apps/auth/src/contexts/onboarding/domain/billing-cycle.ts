import type { StoredM2mLicensePlan } from './m2m-license-plan.repository';

export const BILLING_CYCLES = ['monthly', 'annual'] as const;
export type BillingCycle = (typeof BILLING_CYCLES)[number];

/** Default for a plan's monthly period. */
export const MONTHLY_VALIDITY_DAYS = 30;
/** A monthly period is too short for the configured lead (up to 60 days) to apply as is. */
export const MONTHLY_RENEWAL_LEAD_DAYS = 7;

export type CycleTerms = {
  cycle: BillingCycle;
  firstPerDeviceNgn: number;
  renewalPerDeviceNgn: number;
  validityDays: number;
};

type PricedPlan = Pick<
  StoredM2mLicensePlan,
  'perDeviceYear1Ngn' | 'perDeviceRenewalNgn' | 'perDeviceMonthlyNgn' | 'validityDays' | 'monthlyValidityDays'
> & { annualDiscountPercent?: number | null };

/** Annual price after the plan's annual discount, to the kobo. */
export function discountedAnnualNgn(priceNgn: number, discountPercent: number | null | undefined): number {
  if (!discountPercent) return priceNgn;
  return Math.round(priceNgn * (100 - discountPercent)) / 100;
}

/** What a plan charges and how long it lasts on a cycle; null when the plan isn't sold on that cycle. */
export function cycleTerms(plan: PricedPlan, cycle: BillingCycle): CycleTerms | null {
  if (cycle !== 'monthly') {
    if (plan.perDeviceYear1Ngn === null || plan.perDeviceYear1Ngn === undefined) return null;
    return {
      cycle: 'annual',
      firstPerDeviceNgn: discountedAnnualNgn(plan.perDeviceYear1Ngn, plan.annualDiscountPercent),
      renewalPerDeviceNgn: discountedAnnualNgn(plan.perDeviceRenewalNgn ?? plan.perDeviceYear1Ngn, plan.annualDiscountPercent),
      validityDays: plan.validityDays,
    };
  }
  if (plan.perDeviceMonthlyNgn === null || plan.perDeviceMonthlyNgn === undefined) return null;
  return {
    cycle,
    firstPerDeviceNgn: plan.perDeviceMonthlyNgn,
    renewalPerDeviceNgn: plan.perDeviceMonthlyNgn,
    validityDays: plan.monthlyValidityDays ?? MONTHLY_VALIDITY_DAYS,
  };
}

/**
 * Terms for a tenant already on the plan: a tenant whose cycle stopped selling
 * renews on the plan's other cycle rather than not renewing at all.
 */
export function standingTerms(plan: PricedPlan, cycle: BillingCycle): CycleTerms {
  const other: BillingCycle = cycle === 'monthly' ? 'annual' : 'monthly';
  const terms = cycleTerms(plan, cycle) ?? cycleTerms(plan, other);
  if (!terms) throw new Error('plan_has_no_price');
  return terms;
}

/** Rows written before the cycle existed are annual. */
export function storedBillingCycle(value: unknown): BillingCycle {
  return value === 'monthly' ? 'monthly' : 'annual';
}

export function renewalLeadDaysFor(cycle: BillingCycle, configuredLeadDays: number): number {
  return cycle === 'monthly' ? Math.min(configuredLeadDays, MONTHLY_RENEWAL_LEAD_DAYS) : configuredLeadDays;
}
