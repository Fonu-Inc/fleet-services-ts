import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import {
  applyDeviceStatusFilter,
  type DeviceStatusFilter,
} from "../../domain/device-inventory";
import { deviceHeartbeat, heartbeatWindow } from "../../domain/device-heartbeat";
import type { DeviceLifecycleStatus } from "../../domain/entities/device.entity";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../domain/repositories/device.repository";

export const LAST_SEEN_BUCKETS = ["5min", "1hr", "24hr", "7day", "never"] as const;
export type LastSeenBucket = typeof LAST_SEEN_BUCKETS[number];

const LAST_SEEN_BUCKET_MS: Record<Exclude<LastSeenBucket, "never">, number> = {
  "5min": 5 * 60 * 1000,
  "1hr": 60 * 60 * 1000,
  "24hr": 24 * 60 * 60 * 1000,
  "7day": 7 * 24 * 60 * 60 * 1000,
};

export type ListDevicesFilters = {
  query?: string;
  manufacturer?: string;
  manufacturerIn?: string[];
  tenantId: string;
  /**
   * The status dropdown. Not a repository filter: `online`, `offline`,
   * `unassigned` and `unregistered` cut across the lifecycle, so the whole set is applied in the
   * domain to keep one definition behind the list, the cards and the filter.
   */
  statusFilter?: DeviceStatusFilter;
  lifecycleStatus?: DeviceLifecycleStatus;
  assigned?: boolean;
  vehicleId?: string;
  vehicleIdIn?: readonly string[];
  /** Several buckets match a device in any of them. */
  lastSeenBuckets?: LastSeenBucket[];
};

@Injectable()
export class ListDevicesUseCase {
  constructor(
    @Inject(DEVICE_REPOSITORY)
    private readonly deviceRepository: DeviceRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  /** One page straight from the database; only for lists with no status filter and no search. */
  async executePage(filters: Omit<ListDevicesFilters, "statusFilter" | "query">, offset: number, limit: number) {
    const { items, total } = await this.deviceRepository.findPage(this.repositoryFilters(filters), offset, limit);
    const window = heartbeatWindow(this.config.fleet.deviceOnlineThresholdSeconds);
    return {
      items: items.map((device) => {
        const row = device.toPrimitives();
        return { ...row, heartbeat: deviceHeartbeat(row.lastSeen, window) };
      }),
      total,
    };
  }

  private repositoryFilters(filters: Omit<ListDevicesFilters, "statusFilter">): Parameters<DeviceRepository["findAll"]>[0] {
    const { lastSeenBuckets = [], ...rest } = filters;
    const resolved: Parameters<DeviceRepository["findAll"]>[0] = { ...rest };
    if (lastSeenBuckets.includes("never")) {
      resolved.lastSeenIsNull = true;
    }
    const windows = lastSeenBuckets
      .filter((bucket): bucket is Exclude<LastSeenBucket, "never"> => bucket !== "never")
      .map((bucket) => LAST_SEEN_BUCKET_MS[bucket]);
    if (windows.length > 0) {
      resolved.lastSeenAfter = new Date(Date.now() - Math.max(...windows));
    }
    return resolved;
  }

  async execute(filters: ListDevicesFilters) {
    const { statusFilter, ...rest } = filters;
    const resolved = this.repositoryFilters(rest);
    const devices = await this.deviceRepository.findAll(resolved);
    const window = heartbeatWindow(this.config.fleet.deviceOnlineThresholdSeconds);
    return applyDeviceStatusFilter(
      devices.map((device) => {
        const row = device.toPrimitives();
        return { ...row, heartbeat: deviceHeartbeat(row.lastSeen, window) };
      }),
      statusFilter,
      window,
    );
  }
}
