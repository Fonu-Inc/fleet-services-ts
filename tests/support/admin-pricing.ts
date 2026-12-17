import { DEFAULT_PLAN_SETTINGS } from '@auth/onboarding/domain/m2m-license-plan.repository';
import type { INestApplication } from '@nestjs/common';
import type { BillingSettingsRepository } from '@auth/onboarding/domain/billing-settings.repository';
import type { M2mLicensePlanRepository } from '@auth/onboarding/domain/m2m-license-plan.repository';

/** Prices an admin would have set; the app no longer invents any. */
export const ADMIN_PRICES = {
  installationEnterpriseNgn: 15_000,
  installationOwnerOperatorNgn: 15_000,
  telecomMasterSimNgn: 700,
  trackingDeviceNgn: 40_000,
} as const;

export const ADMIN_PLANS = [
  { code: 'm2m_standard', name: 'M2M Standard License', perDeviceYear1Ngn: 77_000, perDeviceRenewalNgn: 75_000, sortOrder: 1 },
  { code: 'm2m_advance', name: 'M2M Advance License', perDeviceYear1Ngn: 124_000, perDeviceRenewalNgn: 80_000, sortOrder: 2 },
] as const;

export async function seedAdminPrices(settings: BillingSettingsRepository): Promise<void> {
  await settings.savePriced([
    { key: 'installation_fee_enterprise_ngn', value: ADMIN_PRICES.installationEnterpriseNgn },
    { key: 'installation_fee_owner_operator_ngn', value: ADMIN_PRICES.installationOwnerOperatorNgn },
    { key: 'telecom_master_sim_ngn', value: ADMIN_PRICES.telecomMasterSimNgn },
    { key: 'tracking_device_ngn', value: ADMIN_PRICES.trackingDeviceNgn },
  ], 'admin', []);
}

export async function seedAdminPlans(plans: M2mLicensePlanRepository): Promise<void> {
  const now = new Date();
  for (const plan of ADMIN_PLANS) {
    await plans.insertIfMissing({
      id: `m2m-license-plan-${plan.code}`,
      ...plan,
      description: '',
      perDeviceMonthlyNgn: null,
      validityDays: 365,
      monthlyValidityDays: 30,
      components: null,
      lastPriceChangedAt: null,
      ...DEFAULT_PLAN_SETTINGS,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
  }
}

/** Imported late so the tokens match an AppModule loaded after vi.resetModules(). */
export async function seedAdminPricing(app: INestApplication): Promise<void> {
  const { M2M_LICENSE_PLAN_REPOSITORY } = await import('@auth/onboarding/domain/m2m-license-plan.repository');
  const { BILLING_SETTINGS_REPOSITORY } = await import('@auth/onboarding/domain/billing-settings.repository');
  await seedAdminPlans(app.get(M2M_LICENSE_PLAN_REPOSITORY));
  await seedAdminPrices(app.get(BILLING_SETTINGS_REPOSITORY));
}
