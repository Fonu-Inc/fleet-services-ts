import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { STORAGE_USAGE_REPOSITORY, type StorageCountRow, type StorageUsageRepository } from "./storage-usage.repository";

export const FLEET_STORAGE_CATEGORIES = ["pod", "waybill", "compliance"] as const;
export type FleetStorageCategory = (typeof FLEET_STORAGE_CATEGORIES)[number];

export type StorageCategoryUsage = {
  key: FleetStorageCategory;
  files: number;
  /** Sum of the files whose size is recorded; null when none of them is. */
  bytes: number | null;
  /** Files stored before their size was recorded, left out of bytes. */
  unsizedFiles: number;
};

export function summarizeStorageCategories(rows: StorageCountRow[]): StorageCategoryUsage[] {
  return FLEET_STORAGE_CATEGORIES.map((key) => {
    const row = rows.find((r) => r.category === key);
    const files = Number(row?.files ?? 0);
    const sized = Number(row?.sized ?? 0);
    return {
      key,
      files,
      bytes: files > 0 && sized === 0 ? null : Number(row?.bytes ?? 0),
      unsizedFiles: files - sized,
    };
  });
}

@Injectable()
export class StorageUsageService {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(STORAGE_USAGE_REPOSITORY) private readonly storage: StorageUsageRepository,
  ) {}

  async forTenant(tenantId: string): Promise<StorageCategoryUsage[]> {
    if (this.config.persistence.backend !== "mikro-orm") return summarizeStorageCategories([]);
    return summarizeStorageCategories(await this.storage.countByCategory(tenantId));
  }
}
