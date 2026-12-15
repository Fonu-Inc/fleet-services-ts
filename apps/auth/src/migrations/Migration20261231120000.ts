import { Migration } from '@mikro-orm/migrations';

/** One row per liveness widget launch; a result is matched back by its reference, whichever provider sends it. */
export class Migration20261231120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "kyc_liveness_sessions" (
      "id" varchar(64) not null primary key,
      "subject_type" varchar(32) not null,
      "subject_id" varchar(255) not null,
      "provider" varchar(32) null,
      "reference" varchar(64) not null,
      "status" varchar(16) not null,
      "liveness_score" numeric(6,2) null,
      "match_score" numeric(6,2) null,
      "reason" text null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      constraint "kyc_liveness_sessions_status_check" check ("status" in ('pending', 'passed', 'failed', 'abandoned'))
    );`);
    this.addSql(`create unique index if not exists "kyc_liveness_sessions_reference_unique" on "kyc_liveness_sessions" ("reference");`);
    this.addSql(`create index if not exists "kyc_liveness_sessions_subject_idx" on "kyc_liveness_sessions" ("subject_type", "subject_id", "created_at" desc);`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "kyc_liveness_sessions";`);
  }
}
