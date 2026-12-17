import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import {
  M2M_LICENSE_PLAN_REPOSITORY,
  type M2mLicensePlanRepository,
} from '@auth/onboarding/domain/m2m-license-plan.repository';
import { PLAN_FEATURE_REPOSITORY, type PlanFeatureRepository } from '@auth/onboarding/domain/plan-feature.repository';

type FeatureSeed = { name: string; category: string; description: string };

const CORE = 'Core services';
const TRACKING = 'Tracking & security';
const INTELLIGENCE = 'Fleet intelligence';

export const PLAN_FEATURE_SEEDS: readonly FeatureSeed[] = [
  { name: 'GPS tracking device', category: CORE, description: 'The tracker fitted to each vehicle.' },
  { name: 'MTN SIM and data connectivity', category: CORE, description: 'MTN SIM and the data each tracking device uses to report.' },
  { name: 'Platform licence', category: CORE, description: 'Access to the Fleet Pro platform for the account.' },
  { name: 'Mobile app and web portal access', category: CORE, description: 'Use of the platform on the web and in the mobile app.' },
  { name: 'Real-time vehicle tracking', category: TRACKING, description: 'Live vehicle location on the map.' },
  { name: 'Trip history and route playback', category: TRACKING, description: 'Past trips with a replay of the route taken.' },
  { name: 'Geofencing and location alerts', category: TRACKING, description: 'Zones on the map with alerts when vehicles enter or leave.' },
  { name: 'Vehicle security and theft alerts', category: TRACKING, description: 'Alerts for tampering, unauthorised movement and theft.' },
  { name: 'Driving behaviour monitoring', category: INTELLIGENCE, description: 'Harsh braking, acceleration, cornering and speeding per driver.' },
  { name: 'Vehicle maintenance reminders', category: INTELLIGENCE, description: 'Reminders when a vehicle is due for service.' },
  { name: 'Vehicle usage reports and analytics', category: INTELLIGENCE, description: 'Reports and charts of fleet activity.' },
  { name: 'Customer support', category: CORE, description: 'Help from the support team.' },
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
    const seeds: FeatureSeed[] = [
      ...PLAN_FEATURE_SEEDS,
      ...items.flatMap((plan) => plan.components ?? []).map((name) => ({ name, category: '', description: '' })),
    ];
    const now = new Date();
    let order = await this.features.nextSortOrder();
    for (const { name, category, description } of seeds) {
      const inserted = await this.features.insertIfMissing({
        id: `plan-feature-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
        name,
        description,
        category,
        status: 'current',
        isActive: true,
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
