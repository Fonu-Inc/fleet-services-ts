import { Migration } from '@mikro-orm/migrations';

/** Sessions remember whether the mobile app opened them. PINs move to 4 digits, so every 6-digit PIN is cleared to be set again. */
export class Migration20270101002400 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "auth_sessions" add column if not exists "mobile" boolean not null default false;`);
    this.addSql(`delete from "auth_user_pins";`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "auth_sessions" drop column if exists "mobile";`);
  }
}
