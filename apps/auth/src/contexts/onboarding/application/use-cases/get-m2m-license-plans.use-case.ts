import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  BILLING_SETTINGS_REPOSITORY,
  type BillingSettingsRepository,
} from '@auth/onboarding/domain/billing-settings.repository';
import {
  PLAN_FEATURE_REPOSITORY,
  type PlanFeatureRepository,
} from '@auth/onboarding/domain/plan-feature.repository';
import { cycleTerms } from '@auth/onboarding/domain/billing-cycle';
import { upcomingComponents } from './billing/plan-input';
import { telecomMasterSimNgnFrom, trackingDeviceNgnFrom } from './support/installation-fees';

@Injectable()
export class GetM2mLicensePlansUseCase {
  constructor(
    @Inject(M2M_LICENSE_PLAN_REPOSITORY)
    private readonly plans: M2mLicensePlanRepository,
    @Inject(BILLING_SETTINGS_REPOSITORY)
    private readonly settings: BillingSettingsRepository,
    @Optional() @Inject(PLAN_FEATURE_REPOSITORY)
    private readonly features?: PlanFeatureRepository,
  ) {}

  async execute() {
    const [plans, stored, catalog] = await Promise.all([
      this.plans.findActive(),
      this.settings.getAll(),
      this.features?.list() ?? Promise.resolve([]),
    ]);

    return {
      status: true,
      message: 'success',
      data: {
        plans: plans.map((plan) => ({
          code: plan.code,
          name: plan.name,
          description: plan.description,
          perDeviceYear1Ngn: plan.perDeviceYear1Ngn,
          perDeviceRenewalNgn: plan.perDeviceRenewalNgn,
          perDeviceMonthlyNgn: plan.perDeviceMonthlyNgn,
          annualDiscountPercent: plan.annualDiscountPercent,
          annualPriceNgn: cycleTerms(plan, 'annual')?.firstPerDeviceNgn ?? null,
          validityDays: plan.validityDays,
          monthlyValidityDays: plan.monthlyValidityDays,
          components: plan.components ?? [],
          upcomingComponents: upcomingComponents(plan.components, catalog),
        })),
        telecomMasterSimNgn: telecomMasterSimNgnFrom(stored),
        trackingDeviceNgn: trackingDeviceNgnFrom(stored),
      },
    };
  }
}
