import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import { PLAN_FEATURE_REPOSITORY, type PlanFeatureRepository } from '@auth/onboarding/domain/plan-feature.repository';

export const PLAN_FEATURE_SEEDS: readonly string[] = [
  'GPS tracking device',
  'MTN SIM and data connectivity',
  'Platform licence',
  'Mobile app and web portal access',
  'Real-time vehicle tracking',
  'Trip history and route playback',
  'Geofencing and location alerts',
  'Vehicle security and theft alerts',
  'Driving behaviour monitoring',
  'Vehicle maintenance reminders',
  'Vehicle usage reports and analytics',
  'Customer support',
];

@Injectable()
export class PlanFeaturesBootstrapService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlanFeaturesBootstrapService.name);

  constructor(
    @Inject(PLAN_FEATURE_REPOSITORY) private readonly features: PlanFeatureRepository,
    @Inject(M2M_LICENSE_PLAN_REPOSITORY) private readonly plans: M2mLicensePlanRepository,
  ) {}

  /** Seeds the list once and adds any label a plan already uses, so existing plans stay valid. */
  async onApplicationBootstrap(): Promise<void> {
    const { items } = await this.plans.list({ status: 'all', page: 1, limit: 100 });
    const names = [...PLAN_FEATURE_SEEDS, ...items.flatMap((plan) => plan.components ?? [])];
    const now = new Date();
    let order = await this.features.nextSortOrder();
    for (const name of names) {
      const inserted = await this.features.insertIfMissing({
        id: `plan-feature-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
        name,
        status: 'current',
        sortOrder: order,
        createdAt: now,
        updatedAt: now,
      });
      if (inserted) {
        order += 1;
        this.logger.log(`Seeded plan feature ${name}`);
      }
    }
  }
}
