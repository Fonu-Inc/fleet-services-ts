import { errorMessage } from '@shared/errors';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ACCESS_CHANGED_SUBJECT, FEATURE_CATALOG, evaluateFeatures, isRootFeature, requiredSwitches, type FeatureFlagState } from '@shared/access';
import { EVENT_BUS, type EventBus } from '@shared/eventbus';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { SYSTEM_FEATURE_FLAG_REPOSITORY, type SystemFeatureFlag, type SystemFeatureFlagRepository } from './system-feature-flag.repository';

export const FEATURE_FLAGS_CHANGED_SUBJECT = 'tm.system.flags.changed';

const CACHE_TTL_MS = 30_000;

type Snapshot = { flags: FeatureFlagState[]; version: number; expiresAt: number };

/**
 * The flag tree as auth evaluates it. Cached per instance and dropped on every
 * instance when any flag changes. An unreadable table keeps the last copy, or
 * treats every flag as off: a flag nobody can read is not on.
 */
@Injectable()
export class FeatureFlagsService implements OnModuleInit {
  private readonly logger = new Logger(FeatureFlagsService.name);
  private snapshot: Snapshot | null = null;
  private loading: Promise<Snapshot> | null = null;

  constructor(
    @Inject(SYSTEM_FEATURE_FLAG_REPOSITORY) private readonly repository: SystemFeatureFlagRepository,
    @Optional() @Inject(EVENT_BUS) private readonly bus?: EventBus,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.bus
      ?.subscribeEveryInstance?.(FEATURE_FLAGS_CHANGED_SUBJECT, async () => this.invalidate())
      .catch((error: Error) => this.logger.warn(`flags_watch_failed:${error.message}`));
  }

  private readonly listeners: Array<() => void> = [];

  /** Called on this instance whenever any flag changes anywhere. */
  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  invalidate(): void {
    if (this.snapshot) this.snapshot = { ...this.snapshot, expiresAt: 0 };
    this.loading = null;
    for (const listener of this.listeners) listener();
  }

  async version(): Promise<number> {
    return (await this.read()).version;
  }

  async flags(): Promise<FeatureFlagState[]> {
    return (await this.read()).flags;
  }

  /** Keys on for one tenant. The system tenant gets every key. */
  async featuresFor(tenantId: string, organizationType: string | null, planCode: string | null): Promise<string[]> {
    const { flags } = await this.read();
    if (tenantId === SYSTEM_TENANT_ID) return flags.map((flag) => flag.featureKey);
    return [...evaluateFeatures(flags, { tenantId, organizationType, planCode })];
  }

  /** A platform-wide switch: on when it and an ancestor chain up to a parentless flag are on. No plan or rollout applies. */
  async isOn(featureKey: string): Promise<boolean> {
    const byKey = new Map((await this.read()).flags.map((flag) => [flag.featureKey, flag]));
    const on = (key: string, trail: Set<string>): boolean => {
      const flag = byKey.get(key);
      if (!flag || !flag.isEnabled || trail.has(key)) return false;
      const next = new Set(trail).add(key);
      if (!requiredSwitches(key).every((required) => on(required, next))) return false;
      if (flag.parentKeys.length === 0) return true;
      return flag.parentKeys.some((parent) => on(parent, next));
    };
    return on(featureKey, new Set());
  }

  /** False only when the type is a known root that is switched off. */
  async accountTypeOpen(organizationType: string | null | undefined): Promise<boolean> {
    if (!isRootFeature(organizationType)) return true;
    const root = (await this.read()).flags.find((flag) => flag.featureKey === organizationType);
    return root?.isEnabled ?? false;
  }

  async roots(): Promise<{ owner_operator: boolean; enterprise: boolean }> {
    return {
      owner_operator: await this.accountTypeOpen('owner_operator'),
      enterprise: await this.accountTypeOpen('enterprise'),
    };
  }

  /** Tells every auth instance to reload, and every service to drop cached access. */
  announceChange(): void {
    this.invalidate();
    const event = (subject: string, data: Record<string, unknown>) =>
      this.bus
        ?.publish(subject, {
          id: randomUUID(),
          type: subject === ACCESS_CHANGED_SUBJECT ? 'access.changed' : 'flags.changed',
          version: 1,
          occurred_at: new Date().toISOString(),
          tenant_id: SYSTEM_TENANT_ID,
          data,
        })
        .catch((error: Error) => this.logger.warn(`flags_change_publish_failed:${subject}:${error.message}`));
    void event(FEATURE_FLAGS_CHANGED_SUBJECT, {});
    void event(ACCESS_CHANGED_SUBJECT, { all: true });
  }

  private async read(): Promise<Snapshot> {
    if (this.snapshot && this.snapshot.expiresAt > Date.now()) return this.snapshot;
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async load(): Promise<Snapshot> {
    try {
      const rows = await this.repository.list();
      this.snapshot = { flags: rows.map(toState), version: versionOf(rows), expiresAt: Date.now() + CACHE_TTL_MS };
    } catch (error) {
      this.logger.warn(`flags_load_failed:${errorMessage(error)}`);
      // Fails closed: the last copy if there is one, otherwise every flag off.
      this.snapshot = this.snapshot
        ? { ...this.snapshot, expiresAt: Date.now() + 5_000 }
        : {
            flags: FEATURE_CATALOG.map((feature) => ({
              featureKey: feature.key,
              parentKeys: feature.parents,
              planCodes: null,
              isEnabled: false,
              rolloutPercentage: 100,
            })),
            version: 0,
            expiresAt: Date.now() + 5_000,
          };
    }
    return this.snapshot;
  }
}

function toState(flag: SystemFeatureFlag): FeatureFlagState {
  return {
    featureKey: flag.featureKey,
    parentKeys: flag.parentKeys,
    planCodes: flag.planCodes,
    isEnabled: flag.isEnabled,
    rolloutPercentage: flag.rolloutPercentage,
  };
}

function versionOf(rows: SystemFeatureFlag[]): number {
  return rows.reduce((latest, flag) => Math.max(latest, new Date(flag.updatedAt).getTime()), 0);
}
