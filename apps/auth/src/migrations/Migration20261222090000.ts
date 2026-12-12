import { Migration } from '@mikro-orm/migrations';

/** ID card checks keep each attempt's file and can end in a manual review. */
export class Migration20261222090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "onboarding_id_checks"
      add column if not exists "file_key" varchar(512) null,
      add column if not exists "file_name" varchar(255) null,
      add column if not exists "mime_type" varchar(100) null;`);
    this.addSql(`alter table "onboarding_id_checks" drop constraint if exists "onboarding_id_checks_outcome_chk";`);
    this.addSql(`alter table "onboarding_id_checks" add constraint "onboarding_id_checks_outcome_chk" check ("outcome" in ('passed', 'failed', 'review'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "onboarding_id_checks" where "outcome" = 'review';`);
    this.addSql(`alter table "onboarding_id_checks" drop constraint if exists "onboarding_id_checks_outcome_chk";`);
    this.addSql(`alter table "onboarding_id_checks" add constraint "onboarding_id_checks_outcome_chk" check ("outcome" in ('passed', 'failed'));`);
    this.addSql(`alter table "onboarding_id_checks" drop column if exists "file_key", drop column if exists "file_name", drop column if exists "mime_type";`);
  }
}
