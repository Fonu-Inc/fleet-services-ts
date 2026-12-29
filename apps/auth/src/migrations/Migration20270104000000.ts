import { Migration } from '@mikro-orm/migrations';

export class Migration20270104000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "device_orders" add column if not exists "payment_reference" varchar(150) null;`);
    this.addSql(`create index if not exists "device_orders_payment_reference" on "device_orders" ("payment_reference") where "payment_reference" is not null;`);
    this.addSql(`create table if not exists "device_order_waitlist" (
      "id" varchar(80) primary key,
      "tenant_id" varchar(255) null,
      "application_id" varchar(255) null,
      "catalog_id" varchar(255) not null references "system_device_models" ("id"),
      "quantity" integer not null check ("quantity" > 0),
      "pickup_location_id" varchar(64) null,
      "place_state" varchar(128) null,
      "email" text not null,
      "organisation" text not null,
      "joined_at" timestamptz not null default now(),
      "notified_at" timestamptz null,
      "left_at" timestamptz null,
      check ("tenant_id" is not null or "application_id" is not null)
    );`);
    this.addSql(`create unique index if not exists "device_order_waitlist_one_per_model" on "device_order_waitlist"
      (coalesce("application_id", "tenant_id"), "catalog_id") where "left_at" is null;`);
    this.addSql(`create index if not exists "device_order_waitlist_waiting" on "device_order_waitlist" ("catalog_id", "joined_at") where "left_at" is null;`);
    // Customers already waiting under held offers keep their place in line; nothing is held for them from now on.
    this.addSql(`insert into "device_order_waitlist" (id, tenant_id, application_id, catalog_id, quantity, email, organisation, joined_at)
      select 'WL-' || r.id, r.tenant_id, r.application_id, r.catalog_id, r.requested - coalesce(p.quantity, 0), r.email, r.organisation, r.joined_at
      from device_stock_waitlist r
      left join (select request_id, sum(quantity)::int quantity from device_stock_offers where state not in ('held','cancelled') group by request_id) p
        on p.request_id = r.id
      where r.joined_at is not null and r.opted_out_at is null and r.replaces_request_id is null
        and r.requested > coalesce(p.quantity, 0)
        and not exists (select 1 from onboarding_stock_shortfalls s where s.request_id = r.id and s.status = 'waitlist')
        and not exists (select 1 from device_setup_stock_reviews v where v.request_id = r.id and not v.wait_for_remainder)
      on conflict do nothing;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "device_order_waitlist";`);
    this.addSql(`drop index if exists "device_orders_payment_reference";`);
    this.addSql(`alter table "device_orders" drop column if exists "payment_reference";`);
  }
}
