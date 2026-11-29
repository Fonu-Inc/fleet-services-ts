import { Migration } from '@mikro-orm/migrations';

export class Migration20261129170000 extends Migration {
  override async up(): Promise<void> {
    this.addSql("alter table device_stock_email drop constraint device_stock_email_state_check");
    this.addSql("alter table device_stock_email add constraint device_stock_email_state_check check (state in ('Pending','Queued','Sent','Failed'))");
    this.addSql('alter table installation_orders alter column application_id drop not null');
    this.addSql('alter table installation_orders add column stock_offer_id varchar(64), add column stock_installation jsonb, add column stock_email_notice_key text, add column stock_sms_notice_key text');
    this.addSql('alter table installation_orders add constraint installation_orders_stock_offer_id_unique unique (stock_offer_id)');
    this.addSql(`alter table installation_orders add constraint installation_orders_one_source_check
      check ((application_id is not null and stock_offer_id is null and stock_installation is null)
        or (application_id is null and stock_offer_id is not null and stock_installation is not null))`);
  }

  override async down(): Promise<void> {
    this.addSql("update device_stock_email set state = 'Failed', last_error = 'Delivery status unavailable after downgrade' where state = 'Queued'");
    this.addSql("alter table device_stock_email drop constraint device_stock_email_state_check");
    this.addSql("alter table device_stock_email add constraint device_stock_email_state_check check (state in ('Pending','Sent','Failed'))");
    // The original schema cannot represent customer jobs. Refuse a destructive downgrade.
    this.addSql('alter table installation_orders alter column application_id set not null');
    this.addSql('alter table installation_orders drop constraint installation_orders_one_source_check, drop column stock_offer_id, drop column stock_installation, drop column stock_email_notice_key, drop column stock_sms_notice_key');
  }
}
