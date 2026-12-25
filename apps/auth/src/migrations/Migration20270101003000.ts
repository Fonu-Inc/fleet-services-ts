import { Migration } from '@mikro-orm/migrations';

/** Passkeys, and the short-lived single-use tickets that adding one needs. */
export class Migration20270101003000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "auth_passkeys" (
      "id" varchar(64) primary key,
      "user_id" varchar(255) not null,
      "credential_id" text not null unique,
      "public_key" text not null,
      "sign_count" bigint not null default 0,
      "name" varchar(80) not null,
      "created_at" timestamptz not null default now(),
      "last_used_at" timestamptz null
    );`);
    this.addSql(`create index if not exists "auth_passkeys_user_id_idx" on "auth_passkeys" ("user_id");`);
    this.addSql(`create table if not exists "auth_passkey_tickets" (
      "key" text primary key,
      "purpose" varchar(16) not null,
      "user_id" varchar(255) not null,
      "expires_at" timestamptz not null
    );`);
    this.addSql(`create index if not exists "auth_passkey_tickets_expires_at_idx" on "auth_passkey_tickets" ("expires_at");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "auth_passkey_tickets";`);
    this.addSql(`drop table if exists "auth_passkeys";`);
  }
}
