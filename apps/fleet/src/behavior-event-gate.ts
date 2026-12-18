import { Inject, Injectable } from "@nestjs/common";
import {
  BEHAVIOR_EVENT_TYPES,
  type BehaviorEventFilters,
  type BehaviorEventRepository,
  type BehaviorEventType,
  type StoredBehaviorEvent,
} from "./contexts/fleet/drivers/domain/driver-behavior";
import { VIOLATIONS_REPOSITORY, type ViolationsRepository } from "./violations.repository";

const CACHE_MS = 30_000;

/**
 * The behaviour event types an account has switched on: those with at least one
 * active violation rule. Insights, scores and recording only use these types.
 */
@Injectable()
export class EnabledBehaviorTypes {
  private readonly cache = new Map<string, { types: ReadonlySet<BehaviorEventType>; at: number }>();

  constructor(@Inject(VIOLATIONS_REPOSITORY) private readonly rules: Pick<ViolationsRepository, "listActiveRules">) {}

  async forTenant(tenantId: string): Promise<ReadonlySet<BehaviorEventType>> {
    const hit = this.cache.get(tenantId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.types;
    const active = new Set<string>((await this.rules.listActiveRules(tenantId)).map((r) => r.type));
    const types = new Set(BEHAVIOR_EVENT_TYPES.filter((t) => active.has(t)));
    this.cache.set(tenantId, { types, at: Date.now() });
    return types;
  }

  async isEnabled(tenantId: string, type: string): Promise<boolean> {
    return (await this.forTenant(tenantId)).has(type as BehaviorEventType);
  }
}

/** Reads only return events of the types the account has switched on. */
export class EnabledBehaviorEventRepository implements BehaviorEventRepository {
  constructor(
    private readonly inner: BehaviorEventRepository,
    private readonly enabled: EnabledBehaviorTypes,
  ) {}

  save(event: StoredBehaviorEvent): Promise<void> {
    return this.inner.save(event);
  }

  async findAll(tenantId: string, filters: BehaviorEventFilters = {}): Promise<StoredBehaviorEvent[]> {
    const enabled = await this.enabled.forTenant(tenantId);
    const types = [...enabled].filter((t) => (!filters.type || t === filters.type) && (!filters.types || filters.types.includes(t)));
    if (types.length === 0) return [];
    return this.inner.findAll(tenantId, { ...filters, type: undefined, types });
  }

  findById(tenantId: string, id: string): Promise<StoredBehaviorEvent | null> {
    return this.inner.findById(tenantId, id);
  }

  delete(tenantId: string, id: string): Promise<void> {
    return this.inner.delete(tenantId, id);
  }
}
