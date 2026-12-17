import { Migration } from '@mikro-orm/migrations';

/** Plan features get a description, category and active state; plans record draft status and their service settings. */
export class Migration20270101000100 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "billing_plan_features"
      add column if not exists "description" varchar(500) not null default '',
      add column if not exists "category" varchar(80) not null default '',
      add column if not exists "is_active" boolean not null default true;`);
    this.addSql(`update "billing_plan_features" set "category" = case
        when lower("name") in ('gps tracking device', 'mtn sim and data connectivity', 'platform licence',
          'mobile app and web portal access', 'customer support') then 'Core services'
        when lower("name") in ('real-time vehicle tracking', 'trip history and route playback',
          'geofencing and location alerts', 'vehicle security and theft alerts') then 'Tracking & security'
        when lower("name") in ('driving behaviour monitoring', 'vehicle maintenance reminders',
          'vehicle usage reports and analytics') then 'Fleet intelligence'
        else "category" end
      where "category" = '';`);
    this.addSql(`alter table "m2m_license_plans"
      add column if not exists "is_draft" boolean not null default false,
      add column if not exists "annual_discount_percent" numeric(5, 2) null,
      add column if not exists "included_data_mb" int null,
      add column if not exists "allow_data_top_up" boolean not null default false,
      add column if not exists "grace_period_days" int null,
      add column if not exists "allow_auto_renewal" boolean not null default true,
      add column if not exists "reminder_interval_days" int null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "m2m_license_plans"
      drop column if exists "is_draft", drop column if exists "annual_discount_percent",
      drop column if exists "included_data_mb", drop column if exists "allow_data_top_up",
      drop column if exists "grace_period_days", drop column if exists "allow_auto_renewal",
      drop column if exists "reminder_interval_days";`);
    this.addSql(`alter table "billing_plan_features"
      drop column if exists "description", drop column if exists "category", drop column if exists "is_active";`);
  }
}
