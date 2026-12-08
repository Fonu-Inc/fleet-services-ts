import { Migration } from '@mikro-orm/migrations';

/**
 * Monthly billing for the Fleet Management Subscription. A plan sells monthly
 * only once it has a monthly price; every existing application stays annual.
 */
export class Migration20261211090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "m2m_license_plans" add column if not exists "per_device_monthly_ngn" int null;`);
    this.addSql(`alter table "onboarding_applications" add column if not exists "billing_cycle" varchar(16) not null default 'annual';`);
    this.addSql(`alter table "onboarding_applications" drop constraint if exists "onboarding_applications_billing_cycle_check";`);
    this.addSql(`alter table "onboarding_applications" add constraint "onboarding_applications_billing_cycle_check" check ("billing_cycle" in ('monthly', 'annual'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "onboarding_applications" drop constraint if exists "onboarding_applications_billing_cycle_check";`);
    this.addSql(`alter table "onboarding_applications" drop column if exists "billing_cycle";`);
    this.addSql(`alter table "m2m_license_plans" drop column if exists "per_device_monthly_ngn";`);
  }
}
