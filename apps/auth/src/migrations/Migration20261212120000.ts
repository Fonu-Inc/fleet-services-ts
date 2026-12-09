import { Migration } from '@mikro-orm/migrations';

export class Migration20261212120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "device_partner_models" add column if not exists "sample_imei" varchar(20) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "device_partner_models" drop column if exists "sample_imei";`);
  }
}
