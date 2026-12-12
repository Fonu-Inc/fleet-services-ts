import { Migration } from "@mikro-orm/migrations";

/** Free platform stock, oldest first, without scanning every device. */
export class Migration20261219140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create index if not exists "fleet_devices_free_stock_idx" on "fleet_devices" ("created_at", "id")
      where "tenant_id" = 'system' and "vehicle_id" is null and "hold_cause" is null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "fleet_devices_free_stock_idx";`);
  }
}
