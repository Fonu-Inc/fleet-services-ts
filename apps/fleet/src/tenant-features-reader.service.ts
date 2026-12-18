import { Inject, Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import axios from "axios";
import { ACCESS_CHANGED_SUBJECT, changedForEveryone } from "@shared/access";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import { errorMessage, orFallback } from "@shared/errors";

const UNREACHABLE_BACKOFF_MS = 5_000;

type TenantFeatures = { features: Set<string>; organizationType?: string | null };

/**
 * Feature keys on for a tenant, for work no user request carries. Fails
 * closed: when auth cannot be asked, the last answer stands, and a tenant
 * never seen has nothing on.
 */
@Injectable()
export class TenantFeaturesReader implements OnModuleInit {
  private readonly logger = new Logger(TenantFeaturesReader.name);
  private readonly cache = new Map<string, TenantFeatures & { fetchedAtMs: number; provisional?: boolean }>();
  private readonly caller: ServiceCaller;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(EVENT_BUS) private readonly bus?: EventBus,
  ) {
    this.caller = createServiceCaller(config, "fleet");
  }

  async onModuleInit(): Promise<void> {
    await this.bus
      ?.subscribeEveryInstance?.(ACCESS_CHANGED_SUBJECT, async (event) => {
        if (changedForEveryone(event)) this.cache.clear();
      })
      .catch((error: Error) => this.logger.warn(`tenant_features_watch_failed:${error.message}`));
  }

  async isOn(tenantId: string, key: string): Promise<boolean> {
    return (await this.forTenant(tenantId)).has(key);
  }

  async forTenant(tenantId: string): Promise<Set<string>> {
    return (await this.read(tenantId)).features;
  }

  /** The tenant's account type (enterprise, owner_operator, …); undefined while auth has not said. */
  async organizationType(tenantId: string): Promise<string | null | undefined> {
    return (await this.read(tenantId)).organizationType;
  }

  private async read(tenantId: string): Promise<TenantFeatures> {
    const cached = this.cache.get(tenantId);
    const ttl = cached?.provisional ? UNREACHABLE_BACKOFF_MS : this.config.auth.tenantStatusCacheSeconds * 1000;
    if (cached && Date.now() - cached.fetchedAtMs < ttl) return cached;

    const fresh = await this.fetch(tenantId);
    if (!fresh) {
      const fallback = { features: cached?.features ?? new Set<string>(), organizationType: cached?.organizationType };
      this.cache.set(tenantId, { ...fallback, fetchedAtMs: Date.now(), provisional: true });
      return fallback;
    }
    this.cache.set(tenantId, { ...fresh, fetchedAtMs: Date.now() });
    return fresh;
  }

  private async fetch(tenantId: string): Promise<TenantFeatures | undefined> {
    const headers = this.caller.headers("auth", { tenantId, legacyRole: "OWNER_OPERATOR" });
    if (!headers) return undefined;
    return orFallback(async () => {
      const response = await axios.get<{ data?: { features?: string[]; organizationType?: string | null } }>(
        `${this.config.auth.serviceUrl}/auth/internal/usage/features`,
        { headers, timeout: 2000, validateStatus: () => true },
      );
      const data = response.status === 200 ? response.data?.data : undefined;
      if (!Array.isArray(data?.features)) return undefined;
      return { features: new Set(data.features), organizationType: data.organizationType };
    }, undefined, (error) => this.logger.warn(`tenant_features_lookup_failed:${errorMessage(error)}`));
  }
}
