import { Migration } from '@mikro-orm/migrations';

const STATES = (extra: string) => `'reserved','paying','paid','allocated','failed','expired','paid_late','refunding','refunded'${extra}`;
const MOVES = (extra: string) => `('reserved','paying'),('reserved','paid'),('reserved','failed'),('reserved','expired'),
  ('paying','paid'),('paying','failed'),('paying','expired'),
  ('paid','allocated'),('paid','refunding'),
  ('failed','paid_late'),('expired','paid_late'),
  ('paid_late','allocated'),('paid_late','refunding'),
  ('refunding','refunded')${extra}`;
const CHOOSING_MOVES = `,('paid','choosing'),('paid_late','choosing'),('choosing','allocated')`;

/** A paid order whose trackers ran out waits in choosing for the customer to pick again; the payment stays on it. */
export class Migration20270106000000 extends Migration {
  override async up(): Promise<void> {
    this.states(STATES(`,'choosing'`), MOVES(CHOOSING_MOVES));
    this.addSql(`alter table "device_orders" add column if not exists "missing_quantity" int null check ("missing_quantity" > 0);`);
    this.addSql(`alter table "device_order_waitlist" add column if not exists "order_id" varchar(40) null references "device_orders" ("id");`);
    this.addSql(`create unique index if not exists "device_order_waitlist_order" on "device_order_waitlist" ("order_id") where "order_id" is not null and "left_at" is null;`);
    // A paid order's wait sits beside the customer's own entry for the model, and beside another paid order's.
    this.addSql('drop index if exists "device_order_waitlist_one_per_model";');
    this.addSql(`create unique index "device_order_waitlist_one_per_model" on "device_order_waitlist"
      (coalesce("application_id", "tenant_id"), "catalog_id") where "left_at" is null and "order_id" is null;`);
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists "device_order_waitlist_one_per_model";');
    this.addSql(`create unique index "device_order_waitlist_one_per_model" on "device_order_waitlist"
      (coalesce("application_id", "tenant_id"), "catalog_id") where "left_at" is null;`);
    this.addSql('drop index if exists "device_order_waitlist_order";');
    this.addSql('alter table "device_order_waitlist" drop column if exists "order_id";');
    this.addSql('alter table "device_orders" drop column if exists "missing_quantity";');
    this.states(STATES(''), MOVES(''));
  }

  private states(states: string, moves: string) {
    this.addSql('alter table "device_orders" drop constraint if exists "device_orders_state_check";');
    this.addSql(`alter table "device_orders" add constraint "device_orders_state_check" check ("state" in (${states}));`);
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
          if (old.state, new.state) not in (${moves}) then
            raise exception 'a device order cannot move from % to %', old.state, new.state using errcode = '23514';
          end if;
          if nullif(current_setting('device_order.reason', true), '') is null then
            raise exception 'a device order move needs a reason' using errcode = '23514';
          end if;
        end if;
        new.updated_at := now();
        return new;
      end $$;`);
  }
}
