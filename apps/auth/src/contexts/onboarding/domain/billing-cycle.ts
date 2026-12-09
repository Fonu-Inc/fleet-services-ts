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
>;

/** What a plan charges and how long it lasts on a cycle; null when the plan has no monthly price. */
export function cycleTerms(plan: PricedPlan, cycle: BillingCycle): CycleTerms | null {
  if (cycle !== 'monthly') {
    return {
      cycle: 'annual',
      firstPerDeviceNgn: plan.perDeviceYear1Ngn,
      renewalPerDeviceNgn: plan.perDeviceRenewalNgn,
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
 * Terms for a tenant already on the plan: a monthly tenant whose plan stopped
 * selling monthly renews annually rather than not renewing at all.
 */
export function standingTerms(plan: PricedPlan, cycle: BillingCycle): CycleTerms {
  return cycleTerms(plan, cycle) ?? (cycleTerms(plan, 'annual') as CycleTerms);
}

/** Rows written before the cycle existed are annual. */
export function storedBillingCycle(value: unknown): BillingCycle {
  return value === 'monthly' ? 'monthly' : 'annual';
}

export function renewalLeadDaysFor(cycle: BillingCycle, configuredLeadDays: number): number {
  return cycle === 'monthly' ? Math.min(configuredLeadDays, MONTHLY_RENEWAL_LEAD_DAYS) : configuredLeadDays;
}
