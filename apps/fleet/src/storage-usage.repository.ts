export type StorageCountRow = { category: string; files: string | number; sized: string | number; bytes: string | number | null };

export type TenantStorageBytesRow = { tenant_id: string; bytes: string };

/** What fleet's stored files occupy, summed in the database from the sizes recorded at upload. */
export interface StorageUsageRepository {
  countByCategory(tenantId: string): Promise<StorageCountRow[]>;
  bytesPerTenant(): Promise<TenantStorageBytesRow[]>;
}

export const STORAGE_USAGE_REPOSITORY = Symbol("STORAGE_USAGE_REPOSITORY");
