import { Migration } from '@mikro-orm/migrations';

/** One row per day the activity digest went out, so restarts and replicas never send it twice. */
export class Migration20261213105300 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "auth_email_digest_runs" ("day" date primary key, "sent_count" integer not null default 0, "ran_at" timestamptz not null default now());`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "auth_email_digest_runs";`);
  }
}
