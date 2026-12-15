import { Migration } from '@mikro-orm/migrations';

/**
 * A plan can be sold monthly only, so its annual prices may be empty. Plans
 * pick what they include from the plan features list.
 */
export class Migration20261231100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "m2m_license_plans" alter column "per_device_year1_ngn" drop not null;`);
    this.addSql(`alter table "m2m_license_plans" alter column "per_device_renewal_ngn" drop not null;`);
    this.addSql(`create table if not exists "billing_plan_features" (
      "id" varchar(255) not null primary key,
      "name" varchar(120) not null,
      "status" varchar(16) not null default 'current',
      "sort_order" int not null default 0,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      constraint "billing_plan_features_status_check" check ("status" in ('current', 'upcoming'))
    );`);
    this.addSql(`create unique index if not exists "billing_plan_features_name_unique" on "billing_plan_features" (lower("name"));`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "billing_plan_features";`);
    this.addSql(`update "m2m_license_plans" set "per_device_year1_ngn" = 0 where "per_device_year1_ngn" is null;`);
    this.addSql(`update "m2m_license_plans" set "per_device_renewal_ngn" = 0 where "per_device_renewal_ngn" is null;`);
    this.addSql(`alter table "m2m_license_plans" alter column "per_device_year1_ngn" set not null;`);
    this.addSql(`alter table "m2m_license_plans" alter column "per_device_renewal_ngn" set not null;`);
  }
}
