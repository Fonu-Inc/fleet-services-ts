import { Migration } from "@mikro-orm/migrations";

/** Per-tenant fuel-drop alert rules (Settings → Fleet), and each vehicle's last fuel reading to compare against. */
export class Migration20261213104900 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "fleet_fuel_monitoring_settings" (
      "tenant_id" varchar(64) primary key,
      "fuel_anomaly_alerts_enabled" boolean not null default false,
      "fuel_drop_threshold_percent" integer not null default 15 check ("fuel_drop_threshold_percent" between 1 and 100),
      "updated_by" varchar(64) null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now()
    );`);
    this.addSql(`create table if not exists "fleet_vehicle_fuel_levels" (
      "tenant_id" varchar(64) not null,
      "vehicle_id" varchar(64) not null,
      "level_percent" double precision not null,
      "recorded_at" timestamptz not null,
      primary key ("tenant_id", "vehicle_id")
    );`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "fleet_vehicle_fuel_levels";`);
    this.addSql(`drop table if exists "fleet_fuel_monitoring_settings";`);
  }
}
