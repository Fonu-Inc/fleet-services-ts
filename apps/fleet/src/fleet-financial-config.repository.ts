import type { FleetFinancialConfigRecord } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";

/** Each vehicle's cost configuration, one row per (tenant, vehicle). */
export interface FleetFinancialConfigRepository {
  findAll(tenantId: string): Promise<FleetFinancialConfigRecord[]>;
  findOne(tenantId: string, vehicleId: string): Promise<FleetFinancialConfigRecord | null>;
  upsert(config: FleetFinancialConfigRecord): Promise<void>;
}

export const FLEET_FINANCIAL_CONFIG_REPOSITORY = Symbol("FLEET_FINANCIAL_CONFIG_REPOSITORY");
