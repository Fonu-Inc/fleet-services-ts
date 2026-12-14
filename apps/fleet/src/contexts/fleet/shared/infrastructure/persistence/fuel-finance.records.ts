import { EntitySchema } from "@mikro-orm/core";

export class FleetFinancialConfigRecord {
  id!: string;
  tenantId!: string;
  vehicleId!: string;
  monthlyWagesNgn!: number | null;
  monthlyInsuranceNgn!: number | null;
  monthlyDepreciationNgn!: number | null;
  monthlyParkingNgn!: number | null;
  monthlyOtherNgn!: number | null;
  fuelEstimateNgnPerMonth!: number | null;
  maintenanceEstimateNgnPerMonth!: number | null;
  driverWageAllocationMethod!: string | null;
  monthlyDriverWageNgn!: number | null;
  assetPurchasePriceNgn!: number | null;
  assetPurchaseDate!: string | null;
  assetUsefulLifeMonths!: number | null;
  assetSalvageValueNgn!: number | null;
  depreciationMethod!: string | null;
  createdAt!: Date;
  updatedAt!: Date;
}

export const FleetFinancialConfigRecordSchema = new EntitySchema<FleetFinancialConfigRecord>({
  class: FleetFinancialConfigRecord,
  tableName: "fleet_financial_configs",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleId: { type: "string", length: 255 },
    monthlyWagesNgn: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    monthlyInsuranceNgn: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    monthlyDepreciationNgn: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    monthlyParkingNgn: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    monthlyOtherNgn: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    fuelEstimateNgnPerMonth: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    maintenanceEstimateNgnPerMonth: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    driverWageAllocationMethod: { type: "string", length: 32, nullable: true },
    monthlyDriverWageNgn: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    assetPurchasePriceNgn: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    assetPurchaseDate: { type: "string", length: 10, nullable: true },
    assetUsefulLifeMonths: { type: "integer", nullable: true },
    assetSalvageValueNgn: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    depreciationMethod: { type: "string", length: 32, nullable: true },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
  indexes: [{ properties: ["tenantId", "vehicleId"], options: { unique: true } }],
});

export class FleetFuelBudgetRecord {
  id!: string;
  tenantId!: string;
  vehicleId!: string;
  periodType!: string;
  amountNgn!: number;
  createdAt!: Date;
  updatedAt!: Date;
}

export const FleetFuelBudgetRecordSchema = new EntitySchema<FleetFuelBudgetRecord>({
  class: FleetFuelBudgetRecord,
  tableName: "fleet_fuel_budgets",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleId: { type: "string", length: 255, defaultRaw: "''" },
    periodType: { type: "string", length: 16, defaultRaw: "'monthly'" },
    amountNgn: { type: "decimal", precision: 14, scale: 2 },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
  indexes: [{ properties: ["tenantId", "vehicleId"], options: { unique: true } }],
});

export class FleetFuelThresholdRecord {
  id!: string;
  tenantId!: string;
  vehicleType!: string;
  minKmPerLiter!: number;
  updatedAt!: Date;
}

export const FleetFuelThresholdRecordSchema = new EntitySchema<FleetFuelThresholdRecord>({
  class: FleetFuelThresholdRecord,
  tableName: "fleet_fuel_thresholds",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleType: { type: "string", length: 64 },
    minKmPerLiter: { type: "decimal", precision: 8, scale: 2 },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
  indexes: [{ properties: ["tenantId", "vehicleType"], options: { unique: true } }],
});

export class FleetFuelRecordRecord {
  id!: string;
  tenantId!: string;
  vehicleId!: string;
  driverId!: string | null;
  vehicleType!: string | null;
  fuelType!: string | null;
  liters!: number;
  pricePerLiter!: number;
  totalCost!: number;
  station!: string | null;
  odometer!: number | null;
  recordedAt!: Date;
  recordedBy!: string;
  deletedAt!: Date | null;
  auditTrail!: Array<{ at: string; by: string; action: "create" | "edit" | "delete" }>;
  createdAt!: Date;
  updatedAt!: Date;
}

export const FleetFuelRecordRecordSchema = new EntitySchema<FleetFuelRecordRecord>({
  class: FleetFuelRecordRecord,
  tableName: "fleet_fuel_records",
  properties: {
    id: { type: "string", primary: true },
    tenantId: { type: "string", length: 64 },
    vehicleId: { type: "string", length: 255 },
    driverId: { type: "string", length: 255, nullable: true },
    vehicleType: { type: "string", length: 64, nullable: true },
    fuelType: { type: "string", length: 16, nullable: true },
    liters: { type: "decimal", runtimeType: "number", precision: 12, scale: 3 },
    pricePerLiter: { type: "decimal", runtimeType: "number", precision: 14, scale: 2 },
    totalCost: { type: "decimal", runtimeType: "number", precision: 14, scale: 2 },
    station: { type: "string", length: 255, nullable: true },
    odometer: { type: "decimal", runtimeType: "number", nullable: true, precision: 14, scale: 2 },
    recordedAt: { type: "datetime" },
    recordedBy: { type: "string", length: 255 },
    deletedAt: { type: "datetime", nullable: true },
    auditTrail: { type: "json", defaultRaw: "'[]'" },
    createdAt: { type: "datetime", defaultRaw: "now()" },
    updatedAt: { type: "datetime", onUpdate: () => new Date(), defaultRaw: "now()" },
  },
  indexes: [
    { name: "fleet_fuel_records_tenant_recorded_index", properties: ["tenantId", "recordedAt"] },
    { name: "fleet_fuel_records_tenant_vehicle_index", properties: ["tenantId", "vehicleId"] },
  ],
});
