import { Migration } from '@mikro-orm/migrations';

/** Licence purchases are card payments; the first ones were saved with method "other". */
export class Migration20270101001730 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "onboarding_payments" set "method" = 'card'
      where "reference" like 'LIC-%' and "provider" = 'demo' and "method" = 'other';`);
  }

  override async down(): Promise<void> {}
}
