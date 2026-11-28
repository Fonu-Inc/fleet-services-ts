import { Migration } from '@mikro-orm/migrations';

export class Migration20261128154000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table device_stock_offer_units add column auto_assignment_failed_at timestamptz');
    this.addSql("create index device_stock_offer_units_pending_assignment on device_stock_offer_units(offer_id) where state='paid' and auto_assignment_failed_at is null");
  }

  override async down(): Promise<void> {
    this.addSql('drop index device_stock_offer_units_pending_assignment');
    this.addSql('alter table device_stock_offer_units drop column auto_assignment_failed_at');
  }
}
