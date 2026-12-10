import { Migration } from "@mikro-orm/migrations";

/** The driver assigned to the alert's vehicle when it was raised, so an alert can be attributed to a driver. */
export class Migration20261210152000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_alerts" add column if not exists "driver_id" varchar(255) null;`);
    this.addSql(`create index if not exists "fleet_alerts_tenant_driver_idx" on "fleet_alerts" ("tenant_id", "driver_id");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "fleet_alerts_tenant_driver_idx";`);
    this.addSql(`alter table "fleet_alerts" drop column if exists "driver_id";`);
  }
}
