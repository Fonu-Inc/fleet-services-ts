import { Migration } from '@mikro-orm/migrations';

/** The name the inviter gave, so the invitee activates under it. */
export class Migration20261217100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "auth_invites" add column if not exists "full_name" varchar(255) null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "auth_invites" drop column if exists "full_name";`);
  }
}
