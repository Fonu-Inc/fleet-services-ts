import { Migration } from '@mikro-orm/migrations';

/** kyc_pass_when_off is gone: a KYC flag that is off now always passes everyone unchecked. */
export class Migration20270101000400 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`delete from "system_feature_flags" where "feature_key" = 'kyc_pass_when_off';`);
  }

  override async down(): Promise<void> {}
}
