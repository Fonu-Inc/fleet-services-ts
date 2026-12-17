import { Migration } from '@mikro-orm/migrations';

/** Plus-alias emails stay allowed until production switches the block on. */
export class Migration20270101000300 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "system_feature_flags" set "is_enabled" = false, "updated_at" = now() where "feature_key" = 'block_plus_emails';`);
  }

  override async down(): Promise<void> {}
}
