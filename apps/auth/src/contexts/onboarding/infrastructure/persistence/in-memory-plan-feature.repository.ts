import { Injectable, Optional } from '@nestjs/common';
import type { PlanFeatureRepository, StoredPlanFeature } from '@auth/onboarding/domain/plan-feature.repository';
import { InMemoryM2mLicensePlanRepository } from './in-memory-m2m-license-plan.repository';

@Injectable()
export class InMemoryPlanFeatureRepository implements PlanFeatureRepository {
  private readonly features = new Map<string, StoredPlanFeature>();

  constructor(
    @Optional()
    private readonly plans: InMemoryM2mLicensePlanRepository = new InMemoryM2mLicensePlanRepository(),
  ) {}

  async list(): Promise<StoredPlanFeature[]> {
    return [...this.features.values()]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((feature) => ({ ...feature }));
  }

  async findById(id: string): Promise<StoredPlanFeature | null> {
    const found = this.features.get(id);
    return found ? { ...found } : null;
  }

  async insertIfMissing(feature: StoredPlanFeature): Promise<boolean> {
    const taken = [...this.features.values()].some((f) => f.name.toLowerCase() === feature.name.toLowerCase());
    if (taken || this.features.has(feature.id)) return false;
    this.features.set(feature.id, { ...feature });
    return true;
  }

  async update(feature: StoredPlanFeature, previousName: string): Promise<void> {
    this.features.set(feature.id, { ...feature });
    if (feature.name === previousName) return;
    const { items } = await this.plans.list({ status: 'all', page: 1, limit: 10_000 });
    for (const plan of items) {
      if (!plan.components?.some((c) => c.toLowerCase() === previousName.toLowerCase())) continue;
      await this.plans.save({
        ...plan,
        components: plan.components.map((c) => (c.toLowerCase() === previousName.toLowerCase() ? feature.name : c)),
      });
    }
  }

  async nextSortOrder(): Promise<number> {
    return Math.max(0, ...[...this.features.values()].map((f) => f.sortOrder)) + 1;
  }
}
