import { Migration } from '@mikro-orm/migrations';

export class Migration20261212090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "m2m_license_plans" add column if not exists "monthly_validity_days" int not null default 30;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "m2m_license_plans" drop column if exists "monthly_validity_days";`);
  }
}
