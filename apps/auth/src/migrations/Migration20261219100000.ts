import { Migration } from '@mikro-orm/migrations';

/** The device-partner KYC sweep's work list: records still waiting on a verdict, oldest first. */
export class Migration20261219100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql("create index if not exists kyc_records_verifying_idx on kyc_records (updated_at) where status = 'verifying'");
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists kyc_records_verifying_idx');
  }
}
