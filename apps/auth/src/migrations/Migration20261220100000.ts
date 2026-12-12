import { Migration } from '@mikro-orm/migrations';

/** When the current day of wrong two-factor codes began, for the daily lock. */
export class Migration20261220100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "auth_two_factor_enrolments" add column if not exists "failed_codes_since" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "auth_two_factor_enrolments" drop column if exists "failed_codes_since";`);
  }
}
