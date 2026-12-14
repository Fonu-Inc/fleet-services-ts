import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  PLAN_ENTITLEMENTS_REPOSITORY,
  type PlanEntitlementsRepository,
} from './plan-entitlements.repository';
import {
  TENANT_QUOTA_OVERRIDES_REPOSITORY,
  type TenantQuotaOverridesRepository,
} from './tenant-quota-overrides.repository';
import {
  allowanceFor,
  applyQuotaOverrides,
  featureLimit,
  fitsWithinQuota,
  resolveEffectiveEntitlements,
  type PlanEntitlements,
  type QuotaResource,
  type UsageItem,
} from './plan-entitlements';

function ignoreMissingPlan(error: unknown): null {
  if (error instanceof PlanNotEntitledError) return null;
  throw error;
}

function bareEntitlements(): PlanEntitlements {
  return {
    planCode: '',
    paymentModel: 'prepaid',
    inheritsFromCode: null,
    quotas: {},
    limitBehaviour: {},
    features: [],
    allowances: [],
    availableFor: [],
    trialDays: 0,
  };
}

/** Guards against a plan chain that loops back on itself. */
const MAX_INHERITANCE_DEPTH = 8;

export class PlanNotEntitledError extends Error {
  constructor(planCode: string) {
    super(`No entitlements are configured for plan ${planCode}`);
  }
}

export class QuotaExceededError extends Error {
  constructor(resource: QuotaResource, limit: number) {
    super(`This plan allows ${limit} ${resource.replace('_', ' ')}`);
  }
}

/** The one place that answers what a plan allows, inheritance included, so callers cannot disagree. */
@Injectable()
export class EntitlementService {
  constructor(
    @Inject(PLAN_ENTITLEMENTS_REPOSITORY)
    private readonly repository: PlanEntitlementsRepository,
    @Optional()
    @Inject(TENANT_QUOTA_OVERRIDES_REPOSITORY)
    private readonly overrides?: TenantQuotaOverridesRepository,
  ) {}

  /** A tenant's plan with its own limits laid over it. Null when there is neither. */
  async effectiveForTenant(tenantId: string, planCode: string | null): Promise<PlanEntitlements | null> {
    const overrides = this.overrides ? await this.overrides.findByTenant(tenantId) : null;
    const plan = planCode ? await this.effectiveFor(planCode).catch(ignoreMissingPlan) : null;
    const base = plan ?? (overrides && Object.values(overrides).some((limit) => limit !== null) ? bareEntitlements() : null);
    return base && overrides ? applyQuotaOverrides(base, overrides) : base;
  }

  /** The plan's own entitlements merged with everything it inherits. */
  async effectiveFor(planCode: string): Promise<PlanEntitlements> {
    const plan = await this.repository.findByPlanCode(planCode);
    if (!plan) throw new PlanNotEntitledError(planCode);

    const ancestors: PlanEntitlements[] = [];
    const seen = new Set<string>([plan.planCode]);
    let cursor = plan.inheritsFromCode;

    while (cursor && ancestors.length < MAX_INHERITANCE_DEPTH) {
      if (seen.has(cursor)) break;
      seen.add(cursor);

      const parent = await this.repository.findByPlanCode(cursor);
      if (!parent) break;
      ancestors.unshift(parent);
      cursor = parent.inheritsFromCode;
    }

    return resolveEffectiveEntitlements(plan, ancestors);
  }

  /** Refuses the unit that would exceed the plan; currentCount is what the tenant already has. */
  async assertTenantQuota(
    tenantId: string,
    planCode: string | null,
    resource: QuotaResource,
    currentCount: number,
  ): Promise<void> {
    const entitlements = await this.effectiveForTenant(tenantId, planCode);
    if (!entitlements) throw new PlanNotEntitledError(planCode ?? tenantId);
    const quota = entitlements.quotas[resource];
    if (fitsWithinQuota(quota, currentCount)) return;
    if (entitlements.limitBehaviour[resource] !== 'block') return;
    throw new QuotaExceededError(resource, quota as number);
  }

  async assertQuota(planCode: string, resource: QuotaResource, currentCount: number): Promise<void> {
    const entitlements = await this.effectiveFor(planCode);
    const quota = entitlements.quotas[resource];
    if (fitsWithinQuota(quota, currentCount)) return;

    // Only block refuses; warn and allow_and_bill let work continue.
    if (entitlements.limitBehaviour[resource] !== 'block') return;
    throw new QuotaExceededError(resource, quota as number);
  }

  async hasFeature(planCode: string, key: string): Promise<boolean> {
    return featureLimit(await this.effectiveFor(planCode), key).enabled;
  }

  async featureLimitFor(planCode: string, key: string): Promise<number | null> {
    return featureLimit(await this.effectiveFor(planCode), key).limit;
  }

  async monthlyAllowance(planCode: string, item: UsageItem): Promise<number> {
    return allowanceFor(await this.effectiveFor(planCode), item);
  }
}
