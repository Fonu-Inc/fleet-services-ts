export interface VehicleQuotaReader {
  /**
   * Active-vehicle allowance for a tenant's current plan.
   * `null` means unlimited, which is a distinct value from zero.
   */
  findActiveVehicleLimit(tenantId: string): Promise<number | null>;
}

export const VEHICLE_QUOTA_READER = Symbol("VEHICLE_QUOTA_READER");

/** The owner operator who owns every vehicle in an owner-operator organisation; null for any other tenant. */
export interface TenantOwnerOperatorReader {
  ownerOperatorOf(tenantId: string): Promise<string | null>;
}

export const TENANT_OWNER_OPERATOR_READER = Symbol("TENANT_OWNER_OPERATOR_READER");
