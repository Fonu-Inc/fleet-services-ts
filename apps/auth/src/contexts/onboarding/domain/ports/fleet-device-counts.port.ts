export type StockModel = { manufacturer: string | null; model: string | null };

/** `usable`: not held and still in service. `held`: everything not decommissioned. */
export type TenantDeviceCounts = { usable: number; held: number };

/** Fleet owns device rows; onboarding only needs counts. Every method throws when fleet cannot answer. */
export interface FleetDeviceCountsPort {
  freePlatformStock(model?: StockModel): Promise<number>;
  tenantCounts(tenantId: string): Promise<TenantDeviceCounts>;
}

export const FLEET_DEVICE_COUNTS = Symbol('FLEET_DEVICE_COUNTS');
