import { Inject, Injectable, Logger } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { errorMessage, orFallback } from "@shared/errors";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";

export const SPEEDING_ALERT_TYPES: ReadonlySet<string> = new Set(["overspeeding", "road_speeding", "geofence_speeding"]);

/** A speeding alert's place in the vehicle's current trip. Only the first one of a trip notifies anyone. */
export type SpeedingClaim = { first: boolean; occurrences: number };

export interface SpeedingTripGate {
  /** Counts one speeding alert against the vehicle's current trip. Later ones raise the count on the trip's first alert. */
  claim(tenantId: string, vehicleId: string, alertId: string): Promise<SpeedingClaim>;
}

export const SPEEDING_TRIP_GATE = Symbol("SPEEDING_TRIP_GATE");

const FIRST: SpeedingClaim = { first: true, occurrences: 1 };

/** Whether to send this speeding alert; a failed lookup sends it rather than losing it. */
export async function speedingAlertNotifies(
  gate: SpeedingTripGate | undefined,
  logger: Logger,
  alert: { tenantId: string; vehicleId: string | null | undefined; alertId: string },
): Promise<boolean> {
  if (!gate || !alert.vehicleId) return true;
  const vehicleId = alert.vehicleId;
  const claim = await orFallback(() => gate.claim(alert.tenantId, vehicleId, alert.alertId), FIRST, (error) =>
    logger.warn(`speeding_trip_claim_failed:${vehicleId}:${errorMessage(error)}`));
  return claim.first;
}

@Injectable()
export class MikroSpeedingTripGate implements SpeedingTripGate {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async claim(tenantId: string, vehicleId: string, alertId: string): Promise<SpeedingClaim> {
    const [row] = await this.sql<{ alert_id: string; occurrences: number; trip_started_at: Date }>(
      `insert into fleet_speeding_trip_alerts as t (tenant_id, vehicle_id, trip_started_at, alert_id)
       select p.tenant_id, p.vehicle_id, p.trip_started_at, ?
         from fleet_vehicle_last_positions p
        where p.tenant_id = ? and p.vehicle_id = ? and p.trip_started_at is not null
       on conflict (tenant_id, vehicle_id, trip_started_at) do update
         set occurrences = t.occurrences + 1, last_at = now()
       returning t.alert_id, t.occurrences, t.trip_started_at`,
      [alertId, tenantId, vehicleId],
    );
    if (!row) return FIRST;
    if (row.occurrences === 1) {
      await this.sql(`delete from fleet_speeding_trip_alerts where tenant_id = ? and vehicle_id = ? and trip_started_at < ?`, [
        tenantId, vehicleId, row.trip_started_at,
      ]);
      return FIRST;
    }
    // An absolute count, so an update that lands before the first alert is stored is put right by the next one.
    await this.sql(
      `update fleet_alerts set details = details || jsonb_build_object('trip_speeding_count', ?::int)
        where tenant_id = ? and id = ?`,
      [row.occurrences, tenantId, row.alert_id],
    );
    return { first: false, occurrences: row.occurrences };
  }

  private async sql<T = unknown>(query: string, params: unknown[]): Promise<T[]> {
    const orm = await getFleetOrm(this.config.db);
    return orm.em.fork().getConnection().execute<T[]>(query, params);
  }
}

/** Without trip boundaries every alert is the first, as before. */
@Injectable()
export class NoSpeedingTripGate implements SpeedingTripGate {
  async claim(): Promise<SpeedingClaim> {
    return FIRST;
  }
}
