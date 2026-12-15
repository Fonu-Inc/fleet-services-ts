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

export function toPlanFeatureView(feature: StoredPlanFeature) {
  return { id: feature.id, name: feature.name, status: feature.status, sortOrder: feature.sortOrder };
}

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

  async create(actor: BillingActor, input: { name?: unknown; status?: unknown }) {
    const now = new Date();
    const feature: StoredPlanFeature = {
      id: this.ids.generate(),
      name: requireName(input.name),
      status: input.status === undefined ? 'current' : requireStatus(input.status),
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
      metadata: { name: feature.name, status: feature.status },
    });
    return success({ feature: toPlanFeatureView(feature) }, 'Plan feature added');
  }

  async update(actor: BillingActor, id: string, input: { name?: unknown; status?: unknown }) {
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
      status: input.status === undefined ? current.status : requireStatus(input.status),
      updatedAt: new Date(),
    };
    if (updated.name === current.name && updated.status === current.status) {
      return success({ feature: toPlanFeatureView(current) }, 'No changes');
    }
    await this.features.update(updated, current.name);
    await this.audit.record(actor, {
      action: 'system.billing.plan_feature_updated',
      entityType: 'billing_plan_feature',
      entityId: id,
      summary: `Plan feature ${current.name} updated`,
      metadata: { before: { name: current.name, status: current.status }, after: { name: updated.name, status: updated.status } },
    });
    return success({ feature: toPlanFeatureView(updated) }, 'Plan feature updated');
  }
}
