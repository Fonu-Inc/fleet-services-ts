import { Migration } from '@mikro-orm/migrations';

/** Where a pickup store is, copied to each installation booked there. */
export class Migration20270101002900 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table pickup_locations
      add column if not exists latitude double precision null,
      add column if not exists longitude double precision null`);
  }

  override async down(): Promise<void> {
    this.addSql('alter table pickup_locations drop column if exists latitude, drop column if exists longitude');
  }
}
