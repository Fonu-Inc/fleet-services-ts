import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { getFleetOrm } from "../../shared/infrastructure/persistence/fleet-orm";
import {
  TRIP_GAP_MINUTES,
  type GeoPoint,
  type PositionFix,
  type VehiclePosition,
  type VehiclePositionRepository,
} from "../domain/vehicle-position.repository";

type PositionRow = {
  vehicle_id: string;
  device_id: string | null;
  lat: number | null;
  lng: number | null;
  last_seen: string | number;
  distance_km: string | number | null;
  fuel_level_percent: string | number | null;
  odometer_km: string | number | null;
};

const POINT = "ST_SetSRID(ST_MakePoint(?::float8, ?::float8), 4326)::geography";

const SELECT_TENANT_POSITIONS = `
  select vehicle_id, device_id,
         ST_Y(geom::geometry) as lat, ST_X(geom::geometry) as lng,
         extract(epoch from recorded_at) * 1000 as last_seen,
         ST_Distance(geom, ${POINT}) / 1000 as distance_km,
         fuel_level_percent, odometer_km
    from fleet_vehicle_last_positions
   where tenant_id = ?`;

const SELECT_POSITIONS = `${SELECT_TENANT_POSITIONS} and vehicle_id in (?)`;

// Past this many ids, one bind parameter per id costs more than reading the tenant's rows
// (one per vehicle) and keeping the asked-for ones.
const MANY_IDS = 200;

@Injectable()
export class MikroVehiclePositionRepository implements VehiclePositionRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async record(fix: PositionFix): Promise<boolean> {
    // Keyed by tenant as well as vehicle, so a write naming another tenant's
    // vehicle id lands in the writer's own tenant and touches nothing else.
    const rows = await this.query(
      `insert into fleet_vehicle_last_positions as p
         (vehicle_id, tenant_id, device_id, geom, recorded_at, fuel_level_percent, odometer_km, moving_at, trip_started_at, updated_at)
       values (?, ?, ?, ${POINT}, ?, ?, ?, ?, ?, now())
       on conflict (tenant_id, vehicle_id) do update set
         device_id = coalesce(excluded.device_id, p.device_id),
         trip_started_at = case
           when excluded.moving_at is null then p.trip_started_at
           when p.moving_at is null or p.trip_started_at is null
             or excluded.moving_at - p.moving_at > interval '${TRIP_GAP_MINUTES} minutes' then excluded.moving_at
           else p.trip_started_at end,
         moving_at = coalesce(excluded.moving_at, p.moving_at),
         geom = coalesce(excluded.geom, p.geom),
         fuel_level_percent = coalesce(excluded.fuel_level_percent, p.fuel_level_percent),
         odometer_km = coalesce(excluded.odometer_km, p.odometer_km),
         recorded_at = excluded.recorded_at,
         updated_at = now()
       where p.recorded_at <= excluded.recorded_at or p.recorded_at > now() + interval '10 minutes'
       returning 1`,
      [
        fix.vehicleId,
        fix.tenantId,
        fix.deviceId,
        fix.point?.lng ?? null,
        fix.point?.lat ?? null,
        fix.recordedAt,
        fix.fuelLevelPercent ?? null,
        fix.odometerKm ?? null,
        fix.moving ? fix.recordedAt : null,
        fix.moving ? fix.recordedAt : null,
      ],
    );
    return rows.length > 0;
  }

  async findByVehicleIds(
    tenantId: string,
    vehicleIds: readonly string[],
    origin?: GeoPoint,
  ): Promise<Map<string, VehiclePosition>> {
    if (vehicleIds.length === 0) return new Map();
    if (vehicleIds.length > MANY_IDS) {
      const wanted = new Set(vehicleIds);
      const rows = await this.query<PositionRow>(SELECT_TENANT_POSITIONS, [...originBindings(origin), tenantId]);
      return new Map(rows.filter((row) => wanted.has(row.vehicle_id)).map((row) => [row.vehicle_id, toPosition(row)]));
    }
    const rows = await this.query<PositionRow>(SELECT_POSITIONS, [
      ...originBindings(origin),
      tenantId,
      [...vehicleIds],
    ]);
    return new Map(rows.map((row) => [row.vehicle_id, toPosition(row)]));
  }

  async nearest(
    tenantId: string,
    origin: GeoPoint,
    vehicleIds: readonly string[],
    limit: number,
  ): Promise<VehiclePosition[]> {
    if (vehicleIds.length === 0 || limit <= 0) return [];
    const rows = await this.query<PositionRow>(
      `${SELECT_POSITIONS} and geom is not null order by geom <-> ${POINT} limit ?`,
      [...originBindings(origin), tenantId, [...vehicleIds], ...originBindings(origin), limit],
    );
    return rows.map(toPosition);
  }

  private async query<Row extends object>(sql: string, params: unknown[]): Promise<Row[]> {
    const orm = await getFleetOrm(this.config.db);
    return orm.em.fork().getConnection().execute<Row[]>(sql, params);
  }
}

function originBindings(origin?: GeoPoint): [number | null, number | null] {
  return [origin?.lng ?? null, origin?.lat ?? null];
}

function toPosition(row: PositionRow): VehiclePosition {
  return {
    vehicleId: row.vehicle_id,
    deviceId: row.device_id,
    lat: row.lat,
    lng: row.lng,
    lastSeen: Number(row.last_seen),
    distanceKm: row.distance_km == null ? null : Number(row.distance_km),
    fuelLevelPercent: row.fuel_level_percent == null ? null : Number(row.fuel_level_percent),
    odometerKm: row.odometer_km == null ? null : Number(row.odometer_km),
  };
}
