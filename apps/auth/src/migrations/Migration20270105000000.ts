import { Migration } from '@mikro-orm/migrations';

export class Migration20270105000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "device_orders" add column if not exists "transfer_failed_at" timestamptz null, add column if not exists "transfer_problem" text null;`);
    this.addSql(`create index if not exists "device_orders_transfer_failed" on "device_orders" ("transfer_failed_at") where "transfer_failed_at" is not null;`);
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists "device_orders_transfer_failed";');
    this.addSql('alter table "device_orders" drop column if exists "transfer_problem", drop column if exists "transfer_failed_at";');
  }
}
