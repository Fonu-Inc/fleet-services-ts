import { Migration } from '@mikro-orm/migrations';

const STATES = `'reserved','paying','paid','allocated','failed','expired','paid_late','refunding','refunded'`;
const MOVES = `('reserved','paying'),('reserved','paid'),('reserved','failed'),('reserved','expired'),
  ('paying','paid'),('paying','failed'),('paying','expired'),
  ('paid','allocated'),('paid','refunding'),
  ('failed','paid_late'),('expired','paid_late'),
  ('paid_late','allocated'),('paid_late','refunding'),
  ('refunding','refunded')`;

/** Pay-first device orders: reservations by quantity, a guarded state machine, and the units allocated after payment. */
export class Migration20270102000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "device_orders" (
      "id" varchar(40) primary key,
      "tenant_id" varchar(255) null,
      "application_id" varchar(255) null,
      "catalog_id" varchar(255) not null references "system_device_models" ("id"),
      "manufacturer" varchar(120) not null,
      "model" varchar(120) not null,
      "quantity" int not null check ("quantity" > 0),
      "pickup_location_id" varchar(64) null,
      "place_state" varchar(64) null,
      "email" varchar(320) not null,
      "organisation" varchar(255) not null,
      "state" varchar(16) not null check ("state" in (${STATES})),
      "amount_kobo" bigint not null check ("amount_kobo" > 0),
      "provider" varchar(40) null,
      "authorization_url" text null,
      "reserved_at" timestamptz not null default now(),
      "paid_kobo" bigint null,
      "paid_at" timestamptz null,
      "allocated_at" timestamptz null,
      "refund_kobo" bigint null,
      "refunded_at" timestamptz null,
      "refund_alerted_at" timestamptz null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      constraint "device_orders_owner" check ("tenant_id" is not null or "application_id" is not null)
    );`);
    this.addSql(`create index if not exists "device_orders_reserving" on "device_orders" ("catalog_id")
      where "state" in ('reserved','paying','paid','paid_late');`);
    this.addSql(`create index if not exists "device_orders_tenant" on "device_orders" ("tenant_id", "created_at" desc);`);
    this.addSql(`create index if not exists "device_orders_application" on "device_orders" ("application_id") where "application_id" is not null;`);
    this.addSql(`create unique index if not exists "device_orders_one_open_per_model" on "device_orders" (coalesce("tenant_id", "application_id"), "catalog_id")
      where "state" in ('reserved','paying');`);

    this.addSql(`create table if not exists "device_order_transitions" (
      "id" bigserial primary key,
      "order_id" varchar(40) not null references "device_orders" ("id"),
      "from_state" varchar(16) null,
      "to_state" varchar(16) not null,
      "reason" text not null,
      "at" timestamptz not null default clock_timestamp()
    );`);
    this.addSql(`create index if not exists "device_order_transitions_order" on "device_order_transitions" ("order_id", "id");`);

    this.addSql(`create table if not exists "device_order_units" (
      "order_id" varchar(40) not null references "device_orders" ("id"),
      "device_id" varchar(255) not null,
      "imei" varchar(32) not null,
      "partner_id" varchar(255) null,
      "added_at" timestamptz not null default now(),
      "removed_at" timestamptz null,
      primary key ("order_id", "device_id")
    );`);
    this.addSql(`create unique index if not exists "device_order_units_live" on "device_order_units" ("device_id") where "removed_at" is null;`);

    this.addSql(`create table if not exists "payment_stub_charges" (
      "reference" varchar(80) primary key,
      "amount_kobo" bigint not null,
      "state" varchar(16) not null default 'not_started' check ("state" in ('not_started','in_progress','paid','failed','cancelled')),
      "paid_kobo" bigint null,
      "refund_outcome" varchar(16) not null default 'processed' check ("refund_outcome" in ('processed','pending','failed')),
      "refund_state" varchar(16) null,
      "refunded_kobo" bigint null,
      "updated_at" timestamptz not null default now()
    );`);

    this.addSql(`create or replace function "device_order_guard"() returns trigger language plpgsql as $$
      begin
        if tg_op = 'DELETE' then
          raise exception 'device orders are never deleted' using errcode = '23514';
        end if;
        if tg_op = 'INSERT' then
          if new.state <> 'reserved' then
            raise exception 'a device order starts reserved, not %', new.state using errcode = '23514';
          end if;
          return new;
        end if;
        if new.state is distinct from old.state then
          if (old.state, new.state) not in (${MOVES}) then
            raise exception 'a device order cannot move from % to %', old.state, new.state using errcode = '23514';
          end if;
          if nullif(current_setting('device_order.reason', true), '') is null then
            raise exception 'a device order move needs a reason' using errcode = '23514';
          end if;
        end if;
        new.updated_at := now();
        return new;
      end $$;`);
    this.addSql(`create or replace function "device_order_log"() returns trigger language plpgsql as $$
      begin
        if tg_op = 'INSERT' or new.state is distinct from old.state then
          insert into device_order_transitions(order_id, from_state, to_state, reason)
          values (new.id, case when tg_op = 'INSERT' then null else old.state end, new.state,
            coalesce(nullif(current_setting('device_order.reason', true), ''), 'created'));
          perform set_config('device_order.reason', '', true);
        end if;
        return null;
      end $$;`);
    this.addSql(`drop trigger if exists "device_orders_guard" on "device_orders";`);
    this.addSql(`create trigger "device_orders_guard" before insert or update or delete on "device_orders"
      for each row execute function "device_order_guard"();`);
    this.addSql(`drop trigger if exists "device_orders_log" on "device_orders";`);
    this.addSql(`create trigger "device_orders_log" after insert or update on "device_orders"
      for each row execute function "device_order_log"();`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "payment_stub_charges";`);
    this.addSql(`drop table if exists "device_order_units";`);
    this.addSql(`drop table if exists "device_order_transitions";`);
    this.addSql(`drop trigger if exists "device_orders_guard" on "device_orders";`);
    this.addSql(`drop table if exists "device_orders";`);
    this.addSql(`drop function if exists "device_order_guard"();`);
    this.addSql(`drop function if exists "device_order_log"();`);
  }
}
