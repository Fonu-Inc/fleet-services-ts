import { Inject, Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import axios from "axios";
import { ACCESS_CHANGED_SUBJECT, changedForEveryone } from "@shared/access";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { type ServiceCaller, createServiceCaller } from "@shared/identity";
import { errorMessage, orFallback } from "@shared/errors";

const UNREACHABLE_BACKOFF_MS = 5_000;

/**
 * Feature keys on for a tenant, for work no user request carries. Fails
 * closed: when auth cannot be asked, the last answer stands, and a tenant
 * never seen has nothing on.
 */
@Injectable()
export class TenantFeaturesReader implements OnModuleInit {
  private readonly logger = new Logger(TenantFeaturesReader.name);
  private readonly cache = new Map<string, { features: Set<string>; fetchedAtMs: number; provisional?: boolean }>();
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
    const cached = this.cache.get(tenantId);
    const ttl = cached?.provisional ? UNREACHABLE_BACKOFF_MS : this.config.auth.tenantStatusCacheSeconds * 1000;
    if (cached && Date.now() - cached.fetchedAtMs < ttl) return cached.features;

    const features = await this.fetch(tenantId);
    if (!features) {
      const fallback = cached?.features ?? new Set<string>();
      this.cache.set(tenantId, { features: fallback, fetchedAtMs: Date.now(), provisional: true });
      return fallback;
    }
    this.cache.set(tenantId, { features, fetchedAtMs: Date.now() });
    return features;
  }

  private async fetch(tenantId: string): Promise<Set<string> | undefined> {
    const headers = this.caller.headers("auth", { tenantId, legacyRole: "OWNER_OPERATOR" });
    if (!headers) return undefined;
    return orFallback(async () => {
      const response = await axios.get<{ data?: { features?: string[] } }>(
        `${this.config.auth.serviceUrl}/auth/internal/usage/features`,
        { headers, timeout: 2000, validateStatus: () => true },
      );
      const list = response.status === 200 ? response.data?.data?.features : undefined;
      return Array.isArray(list) ? new Set(list) : undefined;
    }, undefined, (error) => this.logger.warn(`tenant_features_lookup_failed:${errorMessage(error)}`));
  }
}
