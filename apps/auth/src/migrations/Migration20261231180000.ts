import { Migration } from '@mikro-orm/migrations';

export class Migration20261231180000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "installation_device_commands" add column if not exists "sent_via" varchar(16) not null default 'sms';`);
    this.addSql(`alter table "installation_device_commands" add column if not exists "reply" varchar(1000) null;`);
    this.addSql(`alter table "installation_device_commands" add column if not exists "reply_at" timestamptz null;`);
    this.addSql(`alter table "installation_device_commands" alter column "sent_by" drop not null;`);
    this.addSql(`create table if not exists "installation_device_checks" (
      "assignment_id" varchar(64) not null primary key,
      "order_id" varchar(64) not null,
      "status" varchar(16) not null,
      "reason" varchar(500) null,
      "online" boolean null,
      "gps_fix" boolean null,
      "read_back" jsonb null,
      "expected" jsonb null,
      "mismatches" jsonb not null default '[]',
      "corrected" boolean not null default false,
      "gprsset_reply" varchar(1000) null,
      "param_reply" varchar(1000) null,
      "started_at" timestamptz not null default now(),
      "finished_at" timestamptz null
    );`);
    this.addSql(`create index if not exists "installation_device_checks_order_idx" on "installation_device_checks" ("order_id");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "installation_device_checks";`);
    this.addSql(`alter table "installation_device_commands" drop column if exists "reply_at";`);
    this.addSql(`alter table "installation_device_commands" drop column if exists "reply";`);
    this.addSql(`alter table "installation_device_commands" drop column if exists "sent_via";`);
  }
}
