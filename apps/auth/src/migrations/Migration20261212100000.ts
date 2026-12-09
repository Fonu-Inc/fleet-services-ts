import { Migration } from '@mikro-orm/migrations';

export class Migration20261212100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "installer_reports" (
      "id" varchar(64) primary key,
      "installer_id" varchar(64) not null,
      "partner_id" uuid not null references "device_partners" ("id") on delete cascade,
      "reason" varchar(32) not null,
      "details" text null,
      "reported_by" varchar(64) not null,
      "reporter_email" varchar(255) not null,
      "reporter_role" varchar(64) not null,
      "created_at" timestamptz not null default now()
    );`);
    this.addSql(`create index if not exists "installer_reports_installer_idx" on "installer_reports" ("installer_id", "created_at" desc);`);
    this.addSql(`create index if not exists "installer_reports_partner_idx" on "installer_reports" ("partner_id", "created_at" desc);`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "installer_reports";`);
  }
}
