import { BILLING_CYCLES, cycleTerms, type BillingCycle } from '@auth/onboarding/domain/billing-cycle';
import type { M2mLicensePlanRepository } from '@auth/onboarding/domain/m2m-license-plan.repository';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';

/** The plan code to store, or null; checked against the live catalogue so plans retire without a deploy. */
export async function resolveM2mPlanCode(
  plans: M2mLicensePlanRepository,
  value: unknown,
): Promise<string | null> {
  const code = String(value ?? '').trim();
  if (code.length === 0) return null;

  const plan = await plans.findByCode(code);
  if (!plan || !plan.isActive) {
    throw new OnboardingValidationError(
      'm2mPlanCode',
      'That M2M licence plan is not available',
    );
  }
  return plan.code;
}

/**
 * The billing cycle as it will be stored: `current` when none was sent (or the
 * plan's only cycle when it doesn't sell `current`), and only a cycle the plan prices.
 */
export async function resolveBillingCycle(
  plans: M2mLicensePlanRepository,
  planCode: string | null,
  value: unknown,
  current: BillingCycle,
): Promise<BillingCycle> {
  const plan = planCode ? await plans.findByCode(planCode) : null;
  if (value === undefined || value === null || value === '') {
    if (!plan || cycleTerms(plan, current)) return current;
    return current === 'monthly' ? 'annual' : 'monthly';
  }
  if (!BILLING_CYCLES.includes(value as BillingCycle)) {
    throw new OnboardingValidationError('billingCycle', 'billingCycle must be monthly or annual');
  }
  const cycle = value as BillingCycle;
  if (plan && !cycleTerms(plan, cycle)) {
    throw new OnboardingValidationError('billingCycle', `That plan is not sold ${cycle === 'monthly' ? 'monthly' : 'annually'}`);
  }
  return cycle;
}
