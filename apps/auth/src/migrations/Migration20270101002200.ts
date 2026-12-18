import { Migration } from '@mikro-orm/migrations';

/** Sign-in PIN for the mobile app, hashed. A row can hold only a pending reset link. */
export class Migration20270101002200 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "auth_user_pins" (
      "user_id" varchar(255) primary key,
      "pin_hash" text null,
      "failed_attempts" integer not null default 0,
      "reset_token_hash" text null,
      "reset_expires_at" timestamptz null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now()
    );`);
    this.addSql(`create unique index if not exists "auth_user_pins_reset_token_hash_idx" on "auth_user_pins" ("reset_token_hash") where "reset_token_hash" is not null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "auth_user_pins";`);
  }
}
