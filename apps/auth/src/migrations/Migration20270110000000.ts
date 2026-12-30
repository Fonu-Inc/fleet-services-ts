import { Migration } from '@mikro-orm/migrations';

/** Two-factor sign-in and passkeys were removed a release earlier; their tables go now. No way back: the rows are gone. */
export class Migration20270110000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql('drop table if exists "auth_passkey_tickets"');
    this.addSql('drop table if exists "auth_passkeys"');
    this.addSql('drop table if exists "auth_two_factor_enrolments"');
  }

  override async down(): Promise<void> {}
}
