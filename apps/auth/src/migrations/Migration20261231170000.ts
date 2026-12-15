import { Migration } from '@mikro-orm/migrations';

export class Migration20261231170000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "installation_device_assignments" add column if not exists "sim_number" varchar(20) null;`);
    this.addSql(`create table if not exists "installation_device_commands" (
      "id" varchar(64) not null primary key,
      "order_id" varchar(64) not null,
      "assignment_id" varchar(64) not null,
      "command" varchar(500) not null,
      "status" varchar(16) not null,
      "message_id" varchar(128) null,
      "provider_message_id" varchar(128) null,
      "error" varchar(500) null,
      "sent_by" varchar(64) not null,
      "sent_at" timestamptz not null default now()
    );`);
    this.addSql(`create index if not exists "installation_device_commands_assignment_idx" on "installation_device_commands" ("assignment_id", "sent_at" desc);`);
    this.addSql(`create index if not exists "installation_device_commands_order_idx" on "installation_device_commands" ("order_id", "sent_at" desc);`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "installation_device_commands";`);
    this.addSql(`alter table "installation_device_assignments" drop column if exists "sim_number";`);
  }
}
