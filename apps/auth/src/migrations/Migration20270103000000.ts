import { Migration } from '@mikro-orm/migrations';

export class Migration20270103000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "device_orders" add column if not exists "handed_over_at" timestamptz null;`);
    this.addSql(`create index if not exists "device_orders_handover" on "device_orders" ("allocated_at") where "state" = 'allocated' and "handed_over_at" is null;`);
    this.addSql(`create table if not exists "device_order_swaps" (
      "id" bigserial primary key,
      "order_id" varchar(40) not null references "device_orders" ("id"),
      "old_device_id" varchar(255) not null,
      "old_imei" varchar(32) not null,
      "new_device_id" varchar(255) not null,
      "new_imei" varchar(32) not null,
      "partner_id" varchar(255) not null,
      "swapped_by" varchar(64) not null,
      "reason" text null,
      "at" timestamptz not null default clock_timestamp()
    );`);
    this.addSql(`create index if not exists "device_order_swaps_order" on "device_order_swaps" ("order_id", "at");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "device_order_swaps";`);
    this.addSql(`drop index if exists "device_orders_handover";`);
    this.addSql(`alter table "device_orders" drop column if exists "handed_over_at";`);
  }
}
