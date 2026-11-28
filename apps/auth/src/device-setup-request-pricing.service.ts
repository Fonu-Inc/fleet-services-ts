import { Inject, Injectable } from '@nestjs/common';
import { buildSetupRequestCharges, type DeviceSetupRequestCharges } from '@shared/devices';
import {
  BILLING_SETTINGS_REPOSITORY,
  type BillingSettingsRepository,
} from '@auth/onboarding/domain/billing-settings.repository';
import {
  LICENCE_PERIOD_REPOSITORY,
  RENEWAL_FACTS_READER,
  type LicencePeriodRepository,
  type RenewalFactsReader,
} from '@auth/onboarding/domain/licence-period.repository';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { installationFeeFor, toKobo } from '@auth/onboarding/domain/onboarding-order';
import { loadInstallationFees } from '@auth/onboarding/application/use-cases/support/installation-fees';

export class DeviceSetupRequestUnpricedError extends Error {
  constructor(reason: string) {
    super(`This device request cannot be priced: ${reason}`);
    this.name = 'DeviceSetupRequestUnpricedError';
  }
}

/**
 * Prices extra devices the way onboarding prices an order: the tenant's
 * licence plan year-1 price plus the installation fee for their customer type,
 * per device. No tax line, matching the stated formula.
 */
@Injectable()
export class DeviceSetupRequestPricingService {
  constructor(
    @Inject(LICENCE_PERIOD_REPOSITORY) private readonly periods: LicencePeriodRepository,
    @Inject(RENEWAL_FACTS_READER) private readonly facts: RenewalFactsReader,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
    @Inject(BILLING_SETTINGS_REPOSITORY) private readonly settings: BillingSettingsRepository,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
  ) {}

  async chargesFor(tenantId: string, quantity: number): Promise<DeviceSetupRequestCharges> {
    const period = await this.periods.findActiveByTenant(tenantId);
    let planCode: string;
    let customerType;
    if (period) {
      planCode = period.planCode;
      customerType = (await this.facts.facts(tenantId, period.applicationId))?.customerType;
    } else {
      // Selecting a plan at onboarding does not itself create a renewal period.
      // Use the completed application's selection only when no period has ever
      // existed, so an ended licence cannot be priced through this fallback.
      const [application, history] = await Promise.all([
        this.applications.findLatestByTenantId(tenantId),
        this.periods.listByTenant(tenantId),
      ]);
      if (history.length || application?.status !== 'approved' || application.stage !== 'fleet_ready' ||
          !application.m2mPlanCode?.trim()) {
        throw new DeviceSetupRequestUnpricedError('the tenant has no active licence plan');
      }
      planCode = application.m2mPlanCode.trim();
      customerType = application.applicantType;
    }

    const [plan, fees] = await Promise.all([
      this.plans.findByCode(planCode),
      loadInstallationFees(this.settings),
    ]);
    if (!plan) throw new DeviceSetupRequestUnpricedError(`licence plan ${planCode} no longer exists`);
    if (!customerType) throw new DeviceSetupRequestUnpricedError('the tenant\'s customer type is unknown');

    const charges = buildSetupRequestCharges({
      planCode: plan.code,
      planName: plan.name,
      quantity,
      licencePerDeviceKobo: toKobo(plan.perDeviceYear1Ngn),
      installationPerDeviceKobo: toKobo(installationFeeFor(customerType, fees)),
    });
    if (!(charges.totalKobo > 0)) throw new DeviceSetupRequestUnpricedError('the prices come to nothing');
    return charges;
  }
}
