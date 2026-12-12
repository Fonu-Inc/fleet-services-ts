import { Migration } from '@mikro-orm/migrations';

/** Each vehicle licence upload's OCR, detail, owner, expiry and registry checks. */
export class Migration20261223090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "onboarding_vehicle_checks" (
      "id" varchar(64) not null,
      "application_id" varchar(64) not null references "onboarding_applications" ("id") on delete cascade,
      "vehicle_id" varchar(64) not null references "onboarding_application_vehicles" ("id") on delete cascade,
      "document_id" varchar(64) not null,
      "application_reference" varchar(32) not null,
      "applicant_type" varchar(32) not null,
      "outcome" varchar(16) not null,
      "reason" varchar(32) null,
      "summary" text not null,
      "mismatched_fields" jsonb not null default '[]',
      "registration_number" varchar(32) not null,
      "make" varchar(100) not null,
      "model" varchar(100) not null,
      "chassis_number" varchar(64) null,
      "engine_number" varchar(64) null,
      "expected_owner" varchar(255) not null,
      "licence_plate" varchar(32) null,
      "licence_make" varchar(100) null,
      "licence_model" varchar(100) null,
      "licence_owner" varchar(255) null,
      "licence_expiry" date null,
      "registry_owner" varchar(255) null,
      "provider" varchar(32) null,
      "steps" jsonb not null default '[]',
      "file_key" varchar(512) null,
      "file_name" varchar(255) null,
      "mime_type" varchar(100) null,
      "applicant_name" varchar(255) not null,
      "email" varchar(254) not null,
      "phone" varchar(20) not null,
      "verified_by" jsonb null,
      "verified_at" timestamptz null,
      "created_at" timestamptz not null default now(),
      constraint "onboarding_vehicle_checks_pkey" primary key ("id"),
      constraint "onboarding_vehicle_checks_outcome_chk" check ("outcome" in ('passed', 'failed', 'review'))
    );`);
    this.addSql(`create index if not exists "onboarding_vehicle_checks_vehicle_idx" on "onboarding_vehicle_checks" ("vehicle_id", "created_at" desc);`);
    this.addSql(`create index if not exists "onboarding_vehicle_checks_application_idx" on "onboarding_vehicle_checks" ("application_id", "created_at" desc);`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "onboarding_vehicle_checks";`);
  }
}
