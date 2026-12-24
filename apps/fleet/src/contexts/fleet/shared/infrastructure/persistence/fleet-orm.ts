import { MikroORM } from "@mikro-orm/postgresql";
import { retryDbConnect, runMigrationsExclusively, slowQueryLogger } from "@shared/db";
import {
  VehicleRecordSchema,
  DriverRecordSchema,
  DeviceRecordSchema,
  DeviceSetupRequestRecordSchema,
  DeviceVerificationFailureRecordSchema,
} from "./assets.records";
import {
  MaintenanceProfileRecordSchema,
  MaintenanceReminderScheduleRecordSchema,
  MaintenanceRecordOrmSchema,
} from "./maintenance.records";
import {
  DriverConsentRecordSchema,
  DriverBehaviorEventRecordSchema,
  DriverFatigueAnalysisRecordSchema,
} from "./driver-activity.records";
import {
  GeofenceAlertReadRecordSchema,
  GeofenceZoneRecordSchema,
  GeofenceAssignmentRecordSchema,
  ZoneOccupancyRecordSchema,
} from "./geofence.records";
import {
  ComplianceDocumentRecordSchema,
  DocumentRecordSchema,
  DocumentAccessLogRecordSchema,
} from "./documents.records";
import { AuditLogRecordSchema, AlertRecordSchema, ShareLinkRecordSchema } from "./activity.records";
import {
  FleetFinancialConfigRecordSchema,
  FleetFuelBudgetRecordSchema,
  FleetFuelThresholdRecordSchema,
  FleetFuelRecordRecordSchema,
} from "./fuel-finance.records";
import {
  WaybillRecordSchema,
  PricingRuleRecordSchema,
  InvoiceSettingsRecordSchema,
  CustomerInvoiceRecordSchema,
} from "./invoicing.records";

export * from "./assets.records";
export * from "./invoicing.records";
export * from "./maintenance.records";
export * from "./geofence.records";
export * from "./driver-activity.records";
export * from "./documents.records";
export * from "./activity.records";
export * from "./fuel-finance.records";

export type DbConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  dbName: string;
  ssl?: boolean;
  poolMin?: number;
  poolMax?: number;
  poolAcquireTimeoutMs?: number;
};

let ormPromise: Promise<MikroORM> | null = null;

export async function getFleetOrm(cfg: DbConfig) {
  if (ormPromise) {
    return ormPromise;
  }

  ormPromise = retryDbConnect(() => initFleetOrm(cfg), { label: "fleet-orm" }).catch((error) => {
    ormPromise = null;
    throw error;
  });

  return ormPromise;
}

async function initFleetOrm(cfg: DbConfig) {
  const orm = await MikroORM.init({
    loggerFactory: slowQueryLogger("fleet"),
    entities: [
      VehicleRecordSchema,
      DriverRecordSchema,
      DeviceRecordSchema,
      MaintenanceProfileRecordSchema,
      MaintenanceReminderScheduleRecordSchema,
      DriverConsentRecordSchema,
      DriverBehaviorEventRecordSchema,
      DriverFatigueAnalysisRecordSchema,
      GeofenceAlertReadRecordSchema,
      GeofenceZoneRecordSchema,
      GeofenceAssignmentRecordSchema,
      MaintenanceRecordOrmSchema,
      ComplianceDocumentRecordSchema,
      AuditLogRecordSchema,
      AlertRecordSchema,
      DocumentRecordSchema,
      DocumentAccessLogRecordSchema,
      FleetFinancialConfigRecordSchema,
      FleetFuelBudgetRecordSchema,
      FleetFuelThresholdRecordSchema,
      FleetFuelRecordRecordSchema,
      DeviceSetupRequestRecordSchema,
      ZoneOccupancyRecordSchema,
      ShareLinkRecordSchema,
      DeviceVerificationFailureRecordSchema,
      WaybillRecordSchema,
      PricingRuleRecordSchema,
      InvoiceSettingsRecordSchema,
      CustomerInvoiceRecordSchema,
    ],
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    dbName: cfg.dbName,
    driverOptions: { connection: { ssl: cfg.ssl ?? false } },
    pool: { min: cfg.poolMin ?? 2, max: cfg.poolMax ?? 10, acquireTimeoutMillis: cfg.poolAcquireTimeoutMs ?? 8000 },
    migrations: {
      path: process.env.NODE_ENV === "production"
        ? "dist/apps/fleet/src/migrations"
        : "apps/fleet/src/migrations",
      tableName: "mikro_migrations_fleet",
      safe: true,
      glob: "!(*.d).{js,ts}",
    },
  });

  try {
    await runMigrationsExclusively(orm);
    return orm;
  } catch (error) {
    await orm.close().catch(() => undefined);
    throw error;
  }
}
