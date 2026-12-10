import { Migration } from '@mikro-orm/migrations';

export class Migration20261213060000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "device_partner_restocks" add column if not exists "fault_reason" varchar(500) null, add column if not exists "faulted_at" timestamptz null;`);
    this.addSql(`alter table "installers" add column if not exists "lga" varchar(80) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "device_partner_restocks" drop column if exists "fault_reason", drop column if exists "faulted_at";`);
    this.addSql(`alter table "installers" drop column if exists "lga";`);
  }
}
