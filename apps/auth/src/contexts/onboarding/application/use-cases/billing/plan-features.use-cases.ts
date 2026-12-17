import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import { BillingConflictError, BillingNotFoundError, BillingValidationError } from '@auth/onboarding/domain/billing-errors';
import { BILLING_AUDIT, type BillingActor, type BillingAudit } from '@auth/onboarding/domain/ports/billing-audit.port';
import {
  PLAN_FEATURE_REPOSITORY,
  PLAN_FEATURE_STATUSES,
  type PlanFeatureRepository,
  type PlanFeatureStatus,
  type StoredPlanFeature,
} from '@auth/onboarding/domain/plan-feature.repository';
import { success } from './billing-views';
import { requireName } from './plan-input';

function requireStatus(value: unknown): PlanFeatureStatus {
  if (!PLAN_FEATURE_STATUSES.includes(value as PlanFeatureStatus)) {
    throw new BillingValidationError('status', 'status must be current or upcoming');
  }
  return value as PlanFeatureStatus;
}

function optionalText(field: string, value: unknown, max: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.trim().length > max) {
    throw new BillingValidationError(field, `${field} must be at most ${max} characters`);
  }
  return value.trim();
}

function requireActive(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new BillingValidationError('isActive', 'isActive must be true or false');
  return value;
}

type FeatureInput = { name?: unknown; description?: unknown; category?: unknown; status?: unknown; isActive?: unknown };

export function toPlanFeatureView(feature: StoredPlanFeature) {
  return {
    id: feature.id,
    name: feature.name,
    description: feature.description,
    category: feature.category,
    status: feature.status,
    isActive: feature.isActive,
    sortOrder: feature.sortOrder,
    createdAt: feature.createdAt.toISOString(),
  };
}

const AUDITED = ['name', 'description', 'category', 'status', 'isActive'] as const;
const audited = (f: StoredPlanFeature) => Object.fromEntries(AUDITED.map((k) => [k, f[k]]));

@Injectable()
export class PlanFeaturesUseCases {
  constructor(
    @Inject(PLAN_FEATURE_REPOSITORY) private readonly features: PlanFeatureRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(BILLING_AUDIT) private readonly audit: BillingAudit,
  ) {}

  async list() {
    return success({ features: (await this.features.list()).map(toPlanFeatureView) });
  }

  async create(actor: BillingActor, input: FeatureInput) {
    const now = new Date();
    const feature: StoredPlanFeature = {
      id: this.ids.generate(),
      name: requireName(input.name),
      description: optionalText('description', input.description, 500),
      category: optionalText('category', input.category, 80),
      status: input.status === undefined ? 'current' : requireStatus(input.status),
      isActive: input.isActive === undefined ? true : requireActive(input.isActive),
      sortOrder: await this.features.nextSortOrder(),
      createdAt: now,
      updatedAt: now,
    };
    if (!(await this.features.insertIfMissing(feature))) {
      throw new BillingConflictError(`${feature.name} is already on the plan features list`);
    }
    await this.audit.record(actor, {
      action: 'system.billing.plan_feature_created',
      entityType: 'billing_plan_feature',
      entityId: feature.id,
      summary: `Plan feature ${feature.name} added`,
      metadata: audited(feature),
    });
    return success({ feature: toPlanFeatureView(feature) }, 'Plan feature added');
  }

  async update(actor: BillingActor, id: string, input: FeatureInput) {
    const current = await this.features.findById(id);
    if (!current) throw new BillingNotFoundError('Plan feature not found');
    const name = input.name === undefined ? current.name : requireName(input.name);
    if (name.toLowerCase() !== current.name.toLowerCase()) {
      const taken = (await this.features.list()).some((f) => f.id !== id && f.name.toLowerCase() === name.toLowerCase());
      if (taken) throw new BillingConflictError(`${name} is already on the plan features list`);
    }
    const updated: StoredPlanFeature = {
      ...current,
      name,
      description: input.description === undefined ? current.description : optionalText('description', input.description, 500),
      category: input.category === undefined ? current.category : optionalText('category', input.category, 80),
      status: input.status === undefined ? current.status : requireStatus(input.status),
      isActive: input.isActive === undefined ? current.isActive : requireActive(input.isActive),
      updatedAt: new Date(),
    };
    if (AUDITED.every((k) => updated[k] === current[k])) {
      return success({ feature: toPlanFeatureView(current) }, 'No changes');
    }
    await this.features.update(updated, current.name);
    await this.audit.record(actor, {
      action: 'system.billing.plan_feature_updated',
      entityType: 'billing_plan_feature',
      entityId: id,
      summary: `Plan feature ${current.name} updated`,
      metadata: { before: audited(current), after: audited(updated) },
    });
    return success({ feature: toPlanFeatureView(updated) }, 'Plan feature updated');
  }
}
