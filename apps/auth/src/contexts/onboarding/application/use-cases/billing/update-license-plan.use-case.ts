import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage } from '@shared/errors';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import { BillingNotFoundError, BillingValidationError } from '@auth/onboarding/domain/billing-errors';
import {
  realChanges,
  requirePositiveInt,
  requireReason,
  resolveEffectiveDate,
  toPriceChanges,
  type PriceDelta,
} from '@auth/onboarding/domain/billing-pricing';
import {
  BILLING_AUDIT,
  type BillingActor,
  type BillingAudit,
  type BillingAuditEntry,
} from '@auth/onboarding/domain/ports/billing-audit.port';
import type { StoredBillingPriceChange } from '@auth/onboarding/domain/billing-price-change.repository';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
  type StoredM2mLicensePlan,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import {
  PLAN_FEATURE_REPOSITORY,
  type PlanFeatureRepository,
} from '@auth/onboarding/domain/plan-feature.repository';
import { success, toPlanView, toPriceChangeView } from './billing-views';
import {
  catalogComponents,
  optionalDescription,
  optionalMonthlyPrice,
  requireComponents,
  requireSomeCycle,
  requireName,
  applyPlanSettings,
  type PlanSettingsInput,
} from './plan-input';
import { SubscriptionLifecycleService } from '../../../../../subscription-lifecycle.service';

export type UpdateLicensePlanInput = PlanSettingsInput & {
  name?: unknown;
  description?: unknown;
  components?: unknown;
  /** Null, with perDeviceRenewalNgn, stops selling the plan annually. */
  perDeviceYear1Ngn?: unknown;
  perDeviceRenewalNgn?: unknown;
  /** Null stops selling the plan monthly. */
  perDeviceMonthlyNgn?: unknown;
  reason?: unknown;
  effectiveDate?: string;
};

@Injectable()
export class UpdateLicensePlanUseCase {
  private readonly logger = new Logger(UpdateLicensePlanUseCase.name);

  constructor(
    @Inject(M2M_LICENSE_PLAN_REPOSITORY)
    private readonly plans: M2mLicensePlanRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(BILLING_AUDIT) private readonly audit: BillingAudit,
    @Optional()
    @Inject(SubscriptionLifecycleService)
    private readonly lifecycle?: SubscriptionLifecycleService,
    @Optional() @Inject(PLAN_FEATURE_REPOSITORY)
    private readonly features?: PlanFeatureRepository,
  ) {}

  async execute(actor: BillingActor, code: string, input: UpdateLicensePlanInput) {
    const now = new Date();
    const effectiveDate = resolveEffectiveDate(input.effectiveDate, now);
    const priceChanges: StoredBillingPriceChange[] = [];
    const edited: string[] = [];
    const catalog = (await this.features?.list()) ?? [];
    const edits: UpdateLicensePlanInput = this.features && input.components !== undefined
      ? { ...input, components: catalogComponents(requireComponents(input.components), catalog) }
      : input;

    const result = await this.plans.editPriced(code, (existing) => {
      const changed = realChanges(priceDeltas(existing, edits));
      const updated = applyEdits(existing, edits, changed, now);
      if ((updated.perDeviceYear1Ngn === null) !== (updated.perDeviceRenewalNgn === null)) {
        throw new BillingValidationError('perDeviceYear1Ngn', 'perDeviceYear1Ngn and perDeviceRenewalNgn must be set together');
      }
      requireSomeCycle(updated);
      edited.push(...describeEdits(existing, updated));
      if (edited.length === 0) return null;
      if (changed.length > 0) {
        priceChanges.push(
          ...toPriceChanges({
            deltas: changed,
            itemType: 'm2m_plan',
            itemRef: existing.code,
            effectiveDate,
            reason: requireReason(input.reason),
            actor,
            now,
            nextId: () => this.ids.generate(),
          }),
        );
      }
      return { plan: updated, changes: priceChanges };
    });
    if (!result) throw new BillingNotFoundError('Plan not found');
    if (edited.length === 0) {
      return success({ plan: toPlanView(result.before, catalog), priceChanges: [] }, 'No changes');
    }

    await this.audit.record(actor, auditEntry(result.before, edited, priceChanges));
    if (priceChanges.some((change) => change.field === 'renewal' || change.field === 'monthly') || edited.includes('annualDiscountPercent')) {
      await this.lifecycle?.onPlanRepriced(result.before, result.after, now).catch((error: unknown) => {
        this.logger.error(`plan_reprice_tenants_failed:${code}:${errorMessage(error)}`);
      });
    }

    return success({
      plan: toPlanView(result.after, catalog),
      priceChanges: priceChanges.map(toPriceChangeView),
    }, 'Plan updated');
  }
}

function priceDeltas(
  existing: StoredM2mLicensePlan,
  input: UpdateLicensePlanInput,
): PriceDelta[] {
  const deltas: PriceDelta[] = [];
  // History rows hold whole naira, so 0 stands for "not sold" on that cycle.
  if (input.perDeviceYear1Ngn !== undefined) {
    deltas.push({
      field: 'year1',
      oldPriceNgn: existing.perDeviceYear1Ngn ?? 0,
      newPriceNgn: input.perDeviceYear1Ngn === null ? 0 : requirePositiveInt('perDeviceYear1Ngn', input.perDeviceYear1Ngn),
    });
  }
  if (input.perDeviceRenewalNgn !== undefined) {
    deltas.push({
      field: 'renewal',
      oldPriceNgn: existing.perDeviceRenewalNgn ?? 0,
      newPriceNgn: input.perDeviceRenewalNgn === null ? 0 : requirePositiveInt('perDeviceRenewalNgn', input.perDeviceRenewalNgn),
    });
  }
  if (input.perDeviceMonthlyNgn !== undefined) {
    deltas.push({
      field: 'monthly',
      oldPriceNgn: existing.perDeviceMonthlyNgn ?? 0,
      newPriceNgn: optionalMonthlyPrice(input.perDeviceMonthlyNgn) ?? 0,
    });
  }
  return deltas;
}

function applyEdits(
  existing: StoredM2mLicensePlan,
  input: UpdateLicensePlanInput,
  changed: PriceDelta[],
  now: Date,
): StoredM2mLicensePlan {
  const newPrice = (field: PriceDelta['field'], current: number) =>
    changed.find((delta) => delta.field === field)?.newPriceNgn ?? current;

  const settings = applyPlanSettings(existing, input);
  return {
    ...existing,
    ...settings,
    // Saving a draft as not-draft leaves it inactive; activation is its own action.
    isActive: settings.isDraft ? false : existing.isActive,
    name: input.name === undefined ? existing.name : requireName(input.name),
    description:
      input.description === undefined
        ? existing.description
        : optionalDescription(input.description),
    components:
      input.components === undefined
        ? existing.components
        : requireComponents(input.components),
    perDeviceYear1Ngn: newPrice('year1', existing.perDeviceYear1Ngn ?? 0) || null,
    perDeviceRenewalNgn: newPrice('renewal', existing.perDeviceRenewalNgn ?? 0) || null,
    perDeviceMonthlyNgn: newPrice('monthly', existing.perDeviceMonthlyNgn ?? 0) || null,
    lastPriceChangedAt: changed.length > 0 ? now : existing.lastPriceChangedAt,
    updatedAt: now,
  };
}

const EDITABLE_FIELDS = [
  'name',
  'description',
  'perDeviceYear1Ngn',
  'perDeviceRenewalNgn',
  'perDeviceMonthlyNgn',
  'isDraft',
  'annualDiscountPercent',
  'includedDataMb',
  'allowDataTopUp',
  'gracePeriodDays',
  'allowAutoRenewal',
  'reminderIntervalDays',
] as const;

function describeEdits(
  before: StoredM2mLicensePlan,
  after: StoredM2mLicensePlan,
): string[] {
  const edited: string[] = EDITABLE_FIELDS.filter(
    (field) => before[field] !== after[field],
  );
  if (JSON.stringify(before.components) !== JSON.stringify(after.components)) {
    edited.push('components');
  }
  return edited;
}

function auditEntry(
  plan: StoredM2mLicensePlan,
  edited: string[],
  priceChanges: StoredBillingPriceChange[],
): BillingAuditEntry {
  const priced = priceChanges.length > 0;
  return {
    action: priced ? 'system.billing.plan_price_changed' : 'system.billing.plan_updated',
    entityType: 'm2m_license_plan',
    entityId: plan.code,
    summary: priced
      ? `Licence plan ${plan.code} price changed`
      : `Licence plan ${plan.code} updated`,
    metadata: {
      fields: edited,
      priceChanges: priceChanges.map(({ field, oldPriceNgn, newPriceNgn }) => ({
        field,
        oldPriceNgn,
        newPriceNgn,
      })),
      ...(priced && {
        reason: priceChanges[0].reason,
        effectiveDate: priceChanges[0].effectiveDate,
      }),
    },
  };
}
