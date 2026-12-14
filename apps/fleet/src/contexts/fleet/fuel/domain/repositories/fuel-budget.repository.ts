import type { BudgetPeriodType } from "../fuel-budget-period";

export type StoredFuelBudget = {
  id: string;
  tenantId: string;
  vehicleId: string;
  periodType: string;
  amountNgn: number;
  createdAt: Date;
  updatedAt: Date;
};

/** One budget per vehicle, keyed by (tenant, vehicle); the fleet-wide budget has an empty vehicle id. */
export interface FuelBudgetRepository {
  findAll(tenantId: string): Promise<StoredFuelBudget[]>;
  upsert(tenantId: string, vehicleId: string, data: { periodType: BudgetPeriodType; amountNgn: number }): Promise<StoredFuelBudget>;
}

export const FUEL_BUDGET_REPOSITORY = Symbol("FUEL_BUDGET_REPOSITORY");
