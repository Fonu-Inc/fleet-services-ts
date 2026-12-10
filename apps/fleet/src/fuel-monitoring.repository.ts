import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";

export const FUEL_DROP_THRESHOLD_MIN = 1;
export const FUEL_DROP_THRESHOLD_MAX = 100;

export type FuelMonitoringSettings = {
  fuelAnomalyAlertsEnabled: boolean;
  /** Percentage points the tank may lose between two readings before it is an anomaly. */
  fuelDropThresholdPercent: number;
};

export const DEFAULT_FUEL_MONITORING_SETTINGS: FuelMonitoringSettings = {
  fuelAnomalyAlertsEnabled: false,
  fuelDropThresholdPercent: 15,
};

export type FuelReading = { levelPercent: number; recordedAt: Date };

export interface FuelMonitoringRepository {
  find(tenantId: string): Promise<FuelMonitoringSettings | null>;
  save(tenantId: string, settings: FuelMonitoringSettings, updatedBy: string): Promise<void>;
  /** Stores the reading when it is newer than the stored one and returns the one it replaced. */
  swapReading(tenantId: string, vehicleId: string, reading: FuelReading): Promise<FuelReading | null>;
}

export const FUEL_MONITORING_REPOSITORY = Symbol("FUEL_MONITORING_REPOSITORY");

@Injectable()
export class MikroFuelMonitoringRepository implements FuelMonitoringRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async find(tenantId: string): Promise<FuelMonitoringSettings | null> {
    const rows = await (await this.connection()).execute<Array<Record<string, unknown>>>(
      `select fuel_anomaly_alerts_enabled, fuel_drop_threshold_percent from fleet_fuel_monitoring_settings where tenant_id = ?`,
      [tenantId],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      fuelAnomalyAlertsEnabled: Boolean(row.fuel_anomaly_alerts_enabled),
      fuelDropThresholdPercent: Number(row.fuel_drop_threshold_percent),
    };
  }

  async save(tenantId: string, settings: FuelMonitoringSettings, updatedBy: string): Promise<void> {
    await (await this.connection()).execute(
      `insert into fleet_fuel_monitoring_settings (tenant_id, fuel_anomaly_alerts_enabled, fuel_drop_threshold_percent, updated_by, created_at, updated_at)
       values (?, ?, ?, ?, now(), now())
       on conflict (tenant_id) do update set fuel_anomaly_alerts_enabled = excluded.fuel_anomaly_alerts_enabled,
         fuel_drop_threshold_percent = excluded.fuel_drop_threshold_percent, updated_by = excluded.updated_by, updated_at = now()`,
      [tenantId, settings.fuelAnomalyAlertsEnabled, settings.fuelDropThresholdPercent, updatedBy],
      "run",
    );
  }

  async swapReading(tenantId: string, vehicleId: string, reading: FuelReading): Promise<FuelReading | null> {
    const rows = await (await this.connection()).execute<Array<Record<string, unknown>>>(
      `with previous as (
         select level_percent, recorded_at from fleet_vehicle_fuel_levels where tenant_id = ? and vehicle_id = ? for update
       ), written as (
         insert into fleet_vehicle_fuel_levels (tenant_id, vehicle_id, level_percent, recorded_at)
         values (?, ?, ?, ?)
         on conflict (tenant_id, vehicle_id) do update set level_percent = excluded.level_percent, recorded_at = excluded.recorded_at
           where fleet_vehicle_fuel_levels.recorded_at < excluded.recorded_at
         returning 1
       )
       select p.level_percent, p.recorded_at, (select count(*) from written) as written from (select 1) one left join previous p on true`,
      [tenantId, vehicleId, tenantId, vehicleId, reading.levelPercent, reading.recordedAt],
    );
    const row = rows[0];
    if (!row || Number(row.written) === 0 || row.level_percent == null) return null;
    return { levelPercent: Number(row.level_percent), recordedAt: new Date(row.recorded_at as string) };
  }

  private async connection() {
    return (await getFleetOrm(this.config.db)).em.fork().getConnection();
  }
}
