import { Migration } from '@mikro-orm/migrations';

/** Soft holds an applicant sees while unpaid, and paid units that ran out before confirmation. */
export class Migration20261224160000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists onboarding_stock_holds (
      request_id varchar(255) primary key references onboarding_device_requests(id) on delete cascade,
      application_id varchar(255) not null,
      model_id varchar(255) not null references system_device_models(id),
      quantity integer not null check (quantity > 0),
      held_at timestamptz not null default now(),
      drop_notified_at timestamptz null
    )`);
    this.addSql('create index if not exists onboarding_stock_holds_model on onboarding_stock_holds(model_id)');
    this.addSql('create index if not exists onboarding_stock_holds_application on onboarding_stock_holds(application_id)');
    this.addSql(`create table if not exists onboarding_stock_shortfalls (
      id varchar(64) primary key,
      application_id varchar(255) not null,
      payment_reference varchar(255) not null,
      request_id varchar(255) not null,
      model_id varchar(255) not null references system_device_models(id),
      paid integer not null check (paid > 0),
      short integer not null check (short >= 0),
      status text not null default 'open' check (status in ('open','waitlist','refund_pending','refunded','resolved')),
      refund_kobo bigint null,
      notified_at timestamptz null,
      created_at timestamptz not null default now(),
      resolved_at timestamptz null,
      unique (payment_reference, request_id)
    )`);
    this.addSql('create index if not exists onboarding_stock_shortfalls_application on onboarding_stock_shortfalls(application_id)');
    this.addSql("create index if not exists onboarding_stock_shortfalls_waiting on onboarding_stock_shortfalls(created_at) where status in ('waitlist','refund_pending')");
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists onboarding_stock_shortfalls');
    this.addSql('drop table if exists onboarding_stock_holds');
  }
}
