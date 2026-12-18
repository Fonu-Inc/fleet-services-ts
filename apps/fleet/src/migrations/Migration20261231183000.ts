import { Migration } from "@mikro-orm/migrations";

/** The silent-tracker sweep reads fitted devices by last contact every minute. */
export class Migration20261231183000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create index if not exists "fleet_devices_fitted_last_seen_idx" on "fleet_devices" ("last_seen") where "vehicle_id" is not null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "fleet_devices_fitted_last_seen_idx";`);
  }
}
