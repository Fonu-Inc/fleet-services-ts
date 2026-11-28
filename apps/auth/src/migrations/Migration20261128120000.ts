import { Migration } from '@mikro-orm/migrations';

export class Migration20261128120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('alter table onboarding_device_allocations add column stock_notified_quantity integer not null default 0, add column initial_billable integer');
  }

  override async down(): Promise<void> {
    this.addSql('alter table onboarding_device_allocations drop column stock_notified_quantity, drop column initial_billable');
  }
}
