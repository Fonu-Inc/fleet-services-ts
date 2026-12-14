import { errorMessage, orFallback } from '@shared/errors';
import { Inject, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { AppConfigService } from '@shared/config';
import { type ServiceCaller, createServiceCaller } from '@shared/identity';

export const FLEET_STORAGE_KEYS = ['pod', 'waybill', 'compliance'] as const;
export type FleetStorageKey = (typeof FLEET_STORAGE_KEYS)[number];

export type FleetStorageCategory = {
  key: FleetStorageKey;
  files: number;
  bytes: number | null;
  unsizedFiles: number;
};

/** Fleet's stored files per category. Fleet owns those tables, so it is asked rather than read. */
@Injectable()
export class FleetStorageClient {
  private readonly logger = new Logger(FleetStorageClient.name);
  private readonly caller: ServiceCaller;

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, 'auth');
  }

  /** Null when fleet cannot be reached: unknown, not zero. */
  async categories(tenantId: string): Promise<FleetStorageCategory[] | null> {
    const headers = this.caller.headers('fleet', { tenantId, legacyRole: 'OWNER_OPERATOR' });
    if (!headers) return null;

    return orFallback(async () => {
      const response = await axios.get<{ data?: { categories?: FleetStorageCategory[] } }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/storage-usage`,
        { headers, timeout: 3000, validateStatus: () => true },
      );
      const categories = response.data?.data?.categories;
      if (response.status !== 200 || !Array.isArray(categories)) {
        this.logger.warn(`fleet_storage_usage_failed:${tenantId}:status=${response.status}`);
        return null;
      }
      return categories.filter((c) => (FLEET_STORAGE_KEYS as readonly string[]).includes(c.key));
    }, null, (error) => this.logger.warn(`fleet_storage_usage_failed:${tenantId}:${errorMessage(error)}`));
  }
}
