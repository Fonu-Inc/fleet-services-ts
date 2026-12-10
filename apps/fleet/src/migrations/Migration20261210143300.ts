import { Migration } from "@mikro-orm/migrations";

/** Identification details shown on the vehicle's Info tab. */
export class Migration20261210143300 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_vehicles" add column if not exists "engine_number" varchar(50) null;`);
    this.addSql(`alter table "fleet_vehicles" add column if not exists "color" varchar(40) null;`);
    this.addSql(`alter table "fleet_vehicles" add column if not exists "engine_capacity_cc" integer null;`);
    this.addSql(`alter table "fleet_vehicles" add column if not exists "purchase_type" varchar(8) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "fleet_vehicles" drop column if exists "purchase_type";`);
    this.addSql(`alter table "fleet_vehicles" drop column if exists "engine_capacity_cc";`);
    this.addSql(`alter table "fleet_vehicles" drop column if exists "color";`);
    this.addSql(`alter table "fleet_vehicles" drop column if exists "engine_number";`);
  }
}
