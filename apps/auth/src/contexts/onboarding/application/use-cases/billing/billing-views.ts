import type { StoredBillingPriceChange } from '@auth/onboarding/domain/billing-price-change.repository';
import type { StoredM2mLicensePlan } from '@auth/onboarding/domain/m2m-license-plan.repository';
import { upcomingComponents } from './plan-input';

export function toPlanView(plan: StoredM2mLicensePlan, catalog: { name: string; status: string }[] = []) {
  return {
    code: plan.code,
    name: plan.name,
    description: plan.description,
    perDeviceYear1Ngn: plan.perDeviceYear1Ngn,
    perDeviceRenewalNgn: plan.perDeviceRenewalNgn,
    perDeviceMonthlyNgn: plan.perDeviceMonthlyNgn,
    validityDays: plan.validityDays,
    monthlyValidityDays: plan.monthlyValidityDays,
    components: plan.components ?? [],
    upcomingComponents: upcomingComponents(plan.components, catalog),
    isActive: plan.isActive,
    status: plan.isDraft ? 'draft' : plan.isActive ? 'active' : 'inactive',
    isDraft: plan.isDraft,
    annualDiscountPercent: plan.annualDiscountPercent,
    includedDataMb: plan.includedDataMb,
    allowDataTopUp: plan.allowDataTopUp,
    gracePeriodDays: plan.gracePeriodDays,
    allowAutoRenewal: plan.allowAutoRenewal,
    reminderIntervalDays: plan.reminderIntervalDays,
    sortOrder: plan.sortOrder,
    lastPriceChangedAt: plan.lastPriceChangedAt?.toISOString() ?? null,
    createdAt: plan.createdAt.toISOString(),
    updatedAt: plan.updatedAt.toISOString(),
  };
}

export function toPriceChangeView(change: StoredBillingPriceChange) {
  return {
    id: change.id,
    itemType: change.itemType,
    itemRef: change.itemRef,
    field: change.field,
    oldPriceNgn: change.oldPriceNgn,
    newPriceNgn: change.newPriceNgn,
    effectiveDate: change.effectiveDate,
    reason: change.reason,
    changedByUserId: change.changedByUserId,
    changedByName: change.changedByName,
    createdAt: change.createdAt.toISOString(),
  };
}

export function success<T>(data: T, message = 'success') {
  return { status: true, message, data };
}
