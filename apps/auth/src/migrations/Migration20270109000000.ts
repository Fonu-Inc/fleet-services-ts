import { Migration } from '@mikro-orm/migrations';

/** Two-factor sign-in was removed: drop its switch from the stored platform settings. Its tables go in a later release. */
export class Migration20270109000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update "system_settings" set "security" = "security" - 'requireTwoFactor' where "security" ->> 'requireTwoFactor' is not null;`);
  }

  override async down(): Promise<void> {}
}
