import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import { BillingConflictError } from '@auth/onboarding/domain/billing-errors';
import {
  BILLING_AUDIT,
  type BillingActor,
  type BillingAudit,
} from '@auth/onboarding/domain/ports/billing-audit.port';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
  type StoredM2mLicensePlan,
  DEFAULT_PLAN_SETTINGS,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  PLAN_FEATURE_REPOSITORY,
  type PlanFeatureRepository,
} from '@auth/onboarding/domain/plan-feature.repository';
import { success, toPlanView } from './billing-views';
import { MONTHLY_VALIDITY_DAYS } from '@auth/onboarding/domain/billing-cycle';
import {
  optionalDescription,
  catalogComponents,
  deriveCode,
  optionalAnnualPrices,
  optionalMonthlyPrice,
  requireCode,
  requireSomeCycle,
  requireComponents,
  requireName,
  applyPlanSettings,
  type PlanSettingsInput,
} from './plan-input';

export type CreateLicensePlanInput = PlanSettingsInput & {
  /** Derived from the name when left out. */
  code?: unknown;
  name: unknown;
  description?: unknown;
  /** Left out with perDeviceRenewalNgn: not sold annually. */
  perDeviceYear1Ngn?: unknown;
  perDeviceRenewalNgn?: unknown;
  perDeviceMonthlyNgn?: unknown;
  components?: unknown;
  isActive?: boolean;
};

const DEFAULT_VALIDITY_DAYS = 365;

@Injectable()
export class CreateLicensePlanUseCase {
  constructor(
    @Inject(M2M_LICENSE_PLAN_REPOSITORY)
    private readonly plans: M2mLicensePlanRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(BILLING_AUDIT) private readonly audit: BillingAudit,
    @Optional() @Inject(PLAN_FEATURE_REPOSITORY)
    private readonly features?: PlanFeatureRepository,
  ) {}

  async execute(actor: BillingActor, input: CreateLicensePlanInput) {
    const now = new Date();
    const catalog = (await this.features?.list()) ?? [];
    const settings = applyPlanSettings(DEFAULT_PLAN_SETTINGS, input);
    const plan: StoredM2mLicensePlan = {
      id: this.ids.generate(),
      code: input.code === undefined || input.code === null || input.code === ''
        ? deriveCode(requireName(input.name), randomBytes(3).toString('hex'))
        : requireCode(input.code),
      name: requireName(input.name),
      description: optionalDescription(input.description),
      ...optionalAnnualPrices(input.perDeviceYear1Ngn, input.perDeviceRenewalNgn),
      perDeviceMonthlyNgn: optionalMonthlyPrice(input.perDeviceMonthlyNgn),
      validityDays: DEFAULT_VALIDITY_DAYS,
      monthlyValidityDays: MONTHLY_VALIDITY_DAYS,
      components:
        input.components === undefined
          ? null
          : this.features
            ? catalogComponents(requireComponents(input.components), catalog)
            : requireComponents(input.components),
      lastPriceChangedAt: null,
      sortOrder: await this.plans.nextSortOrder(),
      ...settings,
      isActive: settings.isDraft ? false : input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };

    requireSomeCycle(plan);

    if (!(await this.plans.insertIfMissing(plan))) {
      throw new BillingConflictError(`A plan with code ${plan.code} already exists`);
    }

    await this.audit.record(actor, {
      action: 'system.billing.plan_created',
      entityType: 'm2m_license_plan',
      entityId: plan.code,
      summary: `Licence plan ${plan.code} created`,
      metadata: {
        perDeviceYear1Ngn: plan.perDeviceYear1Ngn,
        perDeviceRenewalNgn: plan.perDeviceRenewalNgn,
        perDeviceMonthlyNgn: plan.perDeviceMonthlyNgn,
        validityDays: plan.validityDays,
        monthlyValidityDays: plan.monthlyValidityDays,
        isActive: plan.isActive,
        ...settings,
      },
    });

    return success({ plan: toPlanView(plan, catalog) }, 'Plan created');
  }
}
