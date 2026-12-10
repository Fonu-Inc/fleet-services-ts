import { Migration } from '@mikro-orm/migrations';

export class Migration20261216110000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "iot_sims" add column if not exists "usage_reported_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "iot_sims" drop column if exists "usage_reported_at";`);
  }
}
