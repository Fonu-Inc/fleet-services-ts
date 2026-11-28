import { Migration } from '@mikro-orm/migrations';

export class Migration20261128153000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table device_stock_waitlist add column replaces_request_id varchar(64) references device_stock_waitlist(id)');
    this.addSql('create index device_stock_waitlist_replaces_idx on device_stock_waitlist(replaces_request_id)');
    this.addSql('alter table device_stock_offers add column initial_payment_reference varchar(150)');
    this.addSql('alter table device_stock_offers add column initial_checkout_checked_at timestamptz');
    this.addSql('alter table installation_device_assignments add column expected_manufacturer varchar(120), add column expected_model varchar(120)');
    this.addSql('create index device_stock_offers_initial_reference_idx on device_stock_offers(initial_payment_reference) where initial_payment_reference is not null');
    this.addSql("alter table system_device_models add column onboarding_use_cases jsonb not null default '[]'");
  }
  override async down(): Promise<void> {
    this.addSql("do $$ begin if exists (select 1 from device_stock_waitlist where replaces_request_id is not null) then raise exception 'Resolve onboarding substitutions before reverting'; end if; end $$");
    this.addSql('alter table system_device_models drop column onboarding_use_cases');
    this.addSql('alter table installation_device_assignments drop column expected_manufacturer, drop column expected_model');
    this.addSql('alter table device_stock_offers drop column initial_payment_reference, drop column initial_checkout_checked_at');
    this.addSql('alter table device_stock_waitlist drop column replaces_request_id');
  }
}
