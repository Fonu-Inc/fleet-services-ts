import { Migration } from "@mikro-orm/migrations";

/** A vehicle added in the app is held back from device requests until its three papers clear. */
export class Migration20261231162000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_vehicles" add column if not exists "papers_required" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "fleet_vehicles" drop column if exists "papers_required";`);
  }
}
