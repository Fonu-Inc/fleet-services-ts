import { Migration } from '@mikro-orm/migrations';

/** Postpaid billing is retired: every plan is prepaid. */
export class Migration20261231090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "plan_entitlements" set "payment_model" = 'prepaid' where "payment_model" <> 'prepaid';`);
  }

  override async down(): Promise<void> {}
}
