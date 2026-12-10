import { Migration } from "@mikro-orm/migrations";

/** The latest fuel level and odometer a vehicle's tracker reported, kept with its last position. */
export class Migration20261210143400 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_vehicle_last_positions" add column if not exists "fuel_level_percent" double precision null;`);
    this.addSql(`alter table "fleet_vehicle_last_positions" add column if not exists "odometer_km" double precision null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "fleet_vehicle_last_positions" drop column if exists "odometer_km";`);
    this.addSql(`alter table "fleet_vehicle_last_positions" drop column if exists "fuel_level_percent";`);
  }
}
