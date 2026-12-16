import { Migration } from '@mikro-orm/migrations';

export class Migration20261231200000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "iot_sims" alter column "iccid" drop not null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "iot_sims" alter column "iccid" set not null;`);
  }
}
