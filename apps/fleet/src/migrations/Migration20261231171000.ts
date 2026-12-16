import { Migration } from "@mikro-orm/migrations";

/**
 * Behaviour events for harsh-driving and speeding violations raised before events were kept for vehicles
 * with no driver. Mapped as the live path records them; one event per vehicle, type and moment.
 */
export class Migration20261231171000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`insert into "fleet_driver_behavior_events"
        ("id", "tenant_id", "driver_id", "vehicle_id", "type", "severity", "speed_kph", "latitude", "longitude", "occurred_at", "created_at")
      select gen_random_uuid()::text, x.tenant_id, x.driver_id, x.vehicle_id, x.type, 'medium', x.speed_kph, x.latitude, x.longitude, x.occurred_at, now()
        from (
          select distinct on (vi."tenant_id", vi."vehicle_id", vi."type", vi."occurred_at")
                 vi."tenant_id" as tenant_id, vi."vehicle_id" as vehicle_id, vi."type" as type, vi."occurred_at" as occurred_at,
                 vi."latitude" as latitude, vi."longitude" as longitude,
                 coalesce(fv."assigned_driver_id", fv."owner_operator_id") as driver_id,
                 case when vi."type" = 'overspeeding' and vi."recorded_value" ~ '^[0-9]+(\\.[0-9]+)? km/h$'
                      then split_part(vi."recorded_value", ' ', 1)::double precision end as speed_kph
            from "violations" vi
            left join "fleet_vehicles" fv on fv."id" = vi."vehicle_id" and fv."tenant_id" = vi."tenant_id"
           where vi."type" in ('harsh_braking', 'harsh_acceleration', 'harsh_cornering', 'overspeeding')
             and vi."vehicle_id" is not null
           order by vi."tenant_id", vi."vehicle_id", vi."type", vi."occurred_at", vi."created_at"
        ) x
       where not exists (
         select 1 from "fleet_driver_behavior_events" e
          where e."tenant_id" = x.tenant_id and e."vehicle_id" = x.vehicle_id and e."type" = x.type and e."occurred_at" = x.occurred_at
       );`);
  }

  override async down(): Promise<void> {}
}
