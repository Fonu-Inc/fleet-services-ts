import { Migration } from '@mikro-orm/migrations';

/** Each enterprise customer has at most one customer support partner; a partner looks after many. */
export class Migration20261216131000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "tenant_support_partners" (
      "tenant_id" varchar(64) not null primary key,
      "partner_user_id" varchar(64) not null,
      "assigned_by" varchar(64) null,
      "assigned_at" timestamptz not null default now()
    );`);
    this.addSql(`create index if not exists "tenant_support_partners_partner_index" on "tenant_support_partners" ("partner_user_id");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "tenant_support_partners";`);
  }
}
