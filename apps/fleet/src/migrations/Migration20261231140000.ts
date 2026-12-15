import { Migration } from "@mikro-orm/migrations";

/** When a device request's requester got a receipt. */
export class Migration20261231140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_device_setup_requests" add column if not exists "receipt_sent_at" timestamptz null;`);
    // Requests made before receipts existed get none.
    this.addSql(`update "fleet_device_setup_requests" set "receipt_sent_at" = now() where "receipt_sent_at" is null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "fleet_device_setup_requests" drop column if exists "receipt_sent_at";`);
  }
}
