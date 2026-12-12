import { FEATURE_CATALOG, type FeatureDefinition } from '@shared/access';
export const SYSTEM_FEATURE_FLAG_SCOPES = ['platform'] as const;
export const SYSTEM_FEATURE_FLAG_PHASES = ['phase_3'] as const;

export type SystemFeatureFlag = {
  id: string;
  scope: (typeof SYSTEM_FEATURE_FLAG_SCOPES)[number];
  tenantId: null;
  featureKey: string;
  featureName: string;
  featureDescription: string | null;
  parentKeys: string[];
  planCodes: string[] | null;
  isEnabled: boolean;
  rolloutPercentage: number;
  category: string;
  phase: (typeof SYSTEM_FEATURE_FLAG_PHASES)[number] | null;
  createdAt: Date;
  updatedAt: Date;
};

const SEEDED_OFF = new Set([
  'enable_multi_stakeholder_model',
  'enable_predictive_maintenance',
  'enable_maintenance_workflows',
  'enable_fuel_efficiency_insights',
  'enable_ai_route_optimization',
]);

function categoryOf(feature: FeatureDefinition): string {
  if (feature.platform) return 'platform';
  if (feature.parents.length === 0) return 'account_type';
  if (SEEDED_OFF.has(feature.key)) return 'upcoming';
  return 'feature';
}

export function buildDefaultSystemFeatureFlags(): SystemFeatureFlag[] {
  const now = new Date(0);
  return FEATURE_CATALOG.map((feature) => ({
    id: `system-flag-${feature.key}`,
    scope: 'platform',
    tenantId: null,
    featureKey: feature.key,
    featureName: feature.name,
    featureDescription: feature.description,
    parentKeys: [...feature.parents],
    planCodes: null,
    isEnabled: !SEEDED_OFF.has(feature.key) && !feature.defaultOff,
    rolloutPercentage: 100,
    category: categoryOf(feature),
    phase: SEEDED_OFF.has(feature.key) ? 'phase_3' : null,
    createdAt: now,
    updatedAt: now,
  }));
}

export interface SystemFeatureFlagRepository {
  list(): Promise<SystemFeatureFlag[]>;
  findByFeatureKey(featureKey: string): Promise<SystemFeatureFlag | null>;
  save(flag: SystemFeatureFlag): Promise<void>;
}

export const SYSTEM_FEATURE_FLAG_REPOSITORY = Symbol(
  'SYSTEM_FEATURE_FLAG_REPOSITORY',
);
