import { Migration } from '@mikro-orm/migrations';

export class Migration20261231190000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "installation_live_notices" (
      "assignment_id" varchar(64) not null primary key,
      "order_id" varchar(64) not null,
      "notified_at" timestamptz not null default now()
    );`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "installation_live_notices";`);
  }
}
