import { Migration } from '@mikro-orm/migrations';

/** Each owner-operator ID card upload's OCR, name and registry checks. */
export class Migration20261221120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "onboarding_id_checks" (
      "id" varchar(64) not null,
      "application_id" varchar(64) not null references "onboarding_applications" ("id") on delete cascade,
      "document_id" varchar(64) not null,
      "application_reference" varchar(32) not null,
      "outcome" varchar(16) not null,
      "reason" varchar(32) null,
      "summary" text not null,
      "identification_type" varchar(32) null,
      "identification_number" varchar(32) null,
      "applicant_name" varchar(160) not null,
      "card_name" varchar(160) null,
      "registry_name" varchar(160) null,
      "provider" varchar(32) null,
      "steps" jsonb not null default '[]',
      "email" varchar(254) not null,
      "phone" varchar(20) not null,
      "verified_by" jsonb null,
      "verified_at" timestamptz null,
      "created_at" timestamptz not null default now(),
      constraint "onboarding_id_checks_pkey" primary key ("id"),
      constraint "onboarding_id_checks_outcome_chk" check ("outcome" in ('passed', 'failed'))
    );`);
    this.addSql(`create index if not exists "onboarding_id_checks_application_idx" on "onboarding_id_checks" ("application_id", "created_at" desc);`);
    this.addSql(`create index if not exists "onboarding_id_checks_failed_idx" on "onboarding_id_checks" ("created_at" desc) where "outcome" = 'failed';`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "onboarding_id_checks";`);
  }
}
