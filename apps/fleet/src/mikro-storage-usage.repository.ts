import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import type { StorageCountRow, StorageUsageRepository, TenantStorageBytesRow } from "./storage-usage.repository";

@Injectable()
export class MikroStorageUsageRepository implements StorageUsageRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async countByCategory(tenantId: string): Promise<StorageCountRow[]> {
    const orm = await getFleetOrm(this.config.db);
    // Summed in the database from the sizes recorded at upload; the bucket is never listed.
    return orm.em.getConnection().execute<StorageCountRow[]>(
      `select 'pod' as category, count(*) as files, count(*) as sized, coalesce(sum("size_bytes"), 0) as bytes
         from "fleet_documents" where "tenant_id" = ? and "doc_type" = 'pod'
       union all
       select 'waybill', count(*), count("image_bytes"), coalesce(sum("image_bytes"), 0)
         from "fleet_waybills" where "tenant_id" = ? and "image_key" is not null
       union all
       select 'compliance', count(*), count("file_size"), coalesce(sum("file_size"), 0)
         from "fleet_compliance_documents" where "tenant_id" = ? and "file_url" is not null`,
      [tenantId, tenantId, tenantId],
    );
  }

  /**
   * The document count is unbounded, and pulling every row into memory to add
   * them up would fail on the largest tenant first, which is the one this matters for.
   */
  async bytesPerTenant(): Promise<TenantStorageBytesRow[]> {
    const orm = await getFleetOrm(this.config.db);
    return orm.em
      .getConnection()
      .execute<TenantStorageBytesRow[]>(
        // Every category the storage screen shows (see countByCategory), not PODs alone.
        `select "tenant_id", coalesce(sum("bytes"), 0) as bytes from (
             select "tenant_id", "size_bytes" as bytes from "fleet_documents"
             union all
             select "tenant_id", "image_bytes" from "fleet_waybills" where "image_key" is not null
             union all
             select "tenant_id", "file_size" from "fleet_compliance_documents" where "file_url" is not null
           ) as files group by "tenant_id"`,
      );
  }
}
