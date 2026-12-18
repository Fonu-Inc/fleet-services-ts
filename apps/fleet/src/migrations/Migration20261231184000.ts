import { Migration } from "@mikro-orm/migrations";

/** Trips start when a vehicle moves after standing still; speeding alerts notify once per trip and count the rest. */
export class Migration20261231184000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_vehicle_last_positions" add column if not exists "moving_at" timestamptz null;`);
    this.addSql(`alter table "fleet_vehicle_last_positions" add column if not exists "trip_started_at" timestamptz null;`);
    this.addSql(`create table if not exists "fleet_speeding_trip_alerts" (
      "tenant_id" varchar(64) not null,
      "vehicle_id" varchar(64) not null,
      "trip_started_at" timestamptz not null,
      "alert_id" varchar(255) not null,
      "occurrences" integer not null default 1,
      "last_at" timestamptz not null default now(),
      constraint "fleet_speeding_trip_alerts_pkey" primary key ("tenant_id", "vehicle_id", "trip_started_at")
    );`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "fleet_speeding_trip_alerts";`);
    this.addSql(`alter table "fleet_vehicle_last_positions" drop column if exists "trip_started_at";`);
    this.addSql(`alter table "fleet_vehicle_last_positions" drop column if exists "moving_at";`);
  }
}
