import { Migration } from '@mikro-orm/migrations';

export class Migration20261128140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql("alter table onboarding_device_requests add column device_model_id varchar(255) null references system_device_models(id)");
    this.addSql(`create table device_stock_waitlist (
      id varchar(64) primary key, tenant_id varchar(64) not null, application_id varchar(64),
      reference varchar(64) not null, organisation text not null, email text not null,
      catalog_id varchar(255) not null references system_device_models(id),
      requested integer not null check (requested > 0),
      joined_at timestamptz, opted_out_at timestamptz
    )`);
    this.addSql("create index device_stock_waitlist_fifo on device_stock_waitlist(catalog_id, joined_at, id) where opted_out_at is null");
    this.addSql("create index device_stock_waitlist_application on device_stock_waitlist(application_id)");
    this.addSql(`create table device_stock_offers (
      id varchar(64) primary key, request_id varchar(64) not null references device_stock_waitlist(id),
      quantity integer not null check (quantity > 0), initial_checkout boolean not null default false,
      state text not null check (state in ('held','paid','cancelled')), amount_kobo bigint,
      created_at timestamptz not null default now(), paid_at timestamptz
    )`);
    this.addSql("create index device_stock_offers_request on device_stock_offers(request_id)");
    this.addSql(`create table device_stock_offer_units (
      offer_id varchar(64) not null references device_stock_offers(id),
      device_id varchar(64) not null, state text not null check (state in ('held','paid','assigned','released')),
      assigned_at timestamptz, assigned_by varchar(64), primary key (offer_id, device_id)
    )`);
    this.addSql("create unique index device_stock_offer_unit_exclusive on device_stock_offer_units(device_id) where state in ('held','paid')");
    this.addSql(`create table device_stock_offer_payments (
      reference varchar(96) primary key, offer_id varchar(64) not null references device_stock_offers(id),
      provider text not null, amount_kobo bigint not null check (amount_kobo > 0), authorization_url text,
      state text not null check (state in ('starting','pending','failed','paid','review')), order_summary jsonb,
      created_at timestamptz not null default now(), updated_at timestamptz not null default now()
    )`);
    this.addSql("create unique index device_stock_offer_active_payment on device_stock_offer_payments(offer_id) where state in ('starting','pending','paid')");
    this.addSql(`create table device_stock_email (
      id varchar(150) primary key, request_id varchar(64) not null references device_stock_waitlist(id),
      offer_id varchar(64) references device_stock_offers(id), kind text not null check (kind in ('joined','offer')),
      state text not null default 'Pending' check (state in ('Pending','Sent','Failed')),
      attempts integer not null default 0, last_error text, sent_at timestamptz, updated_at timestamptz not null default now()
    )`);
    this.addSql("create index device_stock_email_pending on device_stock_email(updated_at) where state = 'Pending'");
  }

  override async down(): Promise<void> {
    // Never orphan physical holds when reverting a database with active orders.
    this.addSql("do $$ begin if exists (select 1 from device_stock_offer_units where state in ('held','paid')) then raise exception 'Resolve open device stock offers first'; end if; end $$");
    this.addSql("drop table device_stock_email, device_stock_offer_payments, device_stock_offer_units, device_stock_offers, device_stock_waitlist");
    this.addSql("alter table onboarding_device_requests drop column device_model_id");
  }
}
