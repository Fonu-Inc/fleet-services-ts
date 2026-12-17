import { Migration } from '@mikro-orm/migrations';

/** Transaction history joins each bundle purchase debit to its transactions by purchase key. */
export class Migration20261231235900 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      'create index if not exists "bundle_transactions_tenant_payment_reference_idx" on "bundle_transactions" ("tenant_id", "payment_reference");',
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists "bundle_transactions_tenant_payment_reference_idx";');
  }
}
