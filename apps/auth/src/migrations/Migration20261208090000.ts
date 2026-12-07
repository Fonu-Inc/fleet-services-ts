import { Migration } from '@mikro-orm/migrations';

/** Device model approval requests alert platform staff, grouped so a burst of requests is one or two alerts. */
export class Migration20261208090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "device_partner_models" add column if not exists "approval_alert_at" timestamptz null;`);
    // Models already waiting were visible to staff before alerts existed; don't announce them all at once.
    this.addSql(`update "device_partner_models" set "approval_alert_at" = "updated_at" where "status" = 'waiting';`);
    this.addSql(`insert into "platform_alert_settings" ("alert_type", "enabled", "channels", "recipients", "min_severity")
      values ('device_approvals', true, '["email","in_app"]'::jsonb, '[]'::jsonb, 'low')
      on conflict ("alert_type") do nothing;`);
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "platform_alert_settings" where "alert_type" = 'device_approvals';`);
    this.addSql(`alter table "device_partner_models" drop column if exists "approval_alert_at";`);
  }
}
