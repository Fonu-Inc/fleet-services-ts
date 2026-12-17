import type { StoredBillingPriceChange } from './billing-price-change.repository';

/** Recorded per plan for the admin; renewal still follows the fixed rules in the lifecycle service. */
export type PlanSettings = {
  /** A draft is inactive and not offered until activated. */
  isDraft: boolean;
  annualDiscountPercent: number | null;
  includedDataMb: number | null;
  allowDataTopUp: boolean;
  gracePeriodDays: number | null;
  allowAutoRenewal: boolean;
  reminderIntervalDays: number | null;
};

export const DEFAULT_PLAN_SETTINGS: PlanSettings = {
  isDraft: false,
  annualDiscountPercent: null,
  includedDataMb: null,
  allowDataTopUp: false,
  gracePeriodDays: null,
  allowAutoRenewal: true,
  reminderIntervalDays: null,
};

/** The per-account M2M licence bought before an account exists; not the tenant subscription plans in `subscription-plan.repository.ts`. */
export type StoredM2mLicensePlan = {
  id: string;
  code: string;
  name: string;
  description: string;
  /** Both null means the plan is not sold annually. */
  perDeviceYear1Ngn: number | null;
  perDeviceRenewalNgn: number | null;
  /** Per account per month; null means the plan is sold annually only. */
  perDeviceMonthlyNgn: number | null;
  validityDays: number;
  /** Days a monthly period lasts. */
  monthlyValidityDays: number;
  components: string[] | null;
  lastPriceChangedAt: Date | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
} & PlanSettings;

export type M2mLicensePlanFilter = {
  q?: string;
  status?: 'all' | 'active' | 'inactive' | 'draft';
  page: number;
  limit: number;
};

export type PricedPlanEdit = {
  plan: StoredM2mLicensePlan;
  changes: StoredBillingPriceChange[];
};

export type PricedPlanEditResult = {
  before: StoredM2mLicensePlan;
  after: StoredM2mLicensePlan;
};

export interface M2mLicensePlanRepository {
  save(plan: StoredM2mLicensePlan): Promise<void>;
  findByCode(code: string): Promise<StoredM2mLicensePlan | null>;
  findActive(): Promise<StoredM2mLicensePlan[]>;
  list(
    filter: M2mLicensePlanFilter,
  ): Promise<{ items: StoredM2mLicensePlan[]; total: number }>;
  nextSortOrder(): Promise<number>;
  /** False when the code is already taken; never overwrites. */
  insertIfMissing(plan: StoredM2mLicensePlan): Promise<boolean>;
  /** Locks the plan row and writes what `build` returns, with price history, in one transaction; null when the plan does not exist. */
  editPriced(
    code: string,
    build: (current: StoredM2mLicensePlan) => PricedPlanEdit | null,
  ): Promise<PricedPlanEditResult | null>;
  /** Saves the plan and appends its price history in one transaction. */
  savePriced(
    plan: StoredM2mLicensePlan,
    changes: StoredBillingPriceChange[],
  ): Promise<void>;
}

export const M2M_LICENSE_PLAN_REPOSITORY = Symbol(
  'M2M_LICENSE_PLAN_REPOSITORY',
);
