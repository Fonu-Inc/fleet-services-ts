import { Migration } from "@mikro-orm/migrations";

/** When a device request's requester was told it is ready to book installation. */
export class Migration20261231150000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "fleet_device_setup_requests" add column if not exists "booking_prompt_sent_at" timestamptz null;`);
    // Only requests that became ready in the last day still get a prompt.
    this.addSql(`update "fleet_device_setup_requests" set "booking_prompt_sent_at" = now()
      where "booking_prompt_sent_at" is null and not ("status" = 'ready_for_installation' and "updated_at" > now() - interval '1 day');`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "fleet_device_setup_requests" drop column if exists "booking_prompt_sent_at";`);
  }
}
