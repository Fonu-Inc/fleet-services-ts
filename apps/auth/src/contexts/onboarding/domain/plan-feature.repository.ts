export const PLAN_FEATURE_STATUSES = ['current', 'upcoming'] as const;
export type PlanFeatureStatus = (typeof PLAN_FEATURE_STATUSES)[number];

/** One line a subscription plan can list as included; plans pick their components from these. */
export type StoredPlanFeature = {
  id: string;
  name: string;
  description: string;
  category: string;
  status: PlanFeatureStatus;
  /** Inactive features aren't offered to new plans; plans that list one keep it. */
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
};

export interface PlanFeatureRepository {
  list(): Promise<StoredPlanFeature[]>;
  findById(id: string): Promise<StoredPlanFeature | null>;
  /** False when a feature with the same name (any case) exists; never overwrites. */
  insertIfMissing(feature: StoredPlanFeature): Promise<boolean>;
  /** Saves the edit and, when the name changed, renames that label in every plan's components, in one transaction. */
  update(feature: StoredPlanFeature, previousName: string): Promise<void>;
  nextSortOrder(): Promise<number>;
}

export const PLAN_FEATURE_REPOSITORY = Symbol('PLAN_FEATURE_REPOSITORY');
