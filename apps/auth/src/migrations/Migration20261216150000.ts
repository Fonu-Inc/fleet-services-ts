import { Migration } from '@mikro-orm/migrations';

/** When the applicant was warned that an unpaid, approved account is about to be removed. */
export class Migration20261216150000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "onboarding_applications" add column if not exists "unpaid_reminder_sent_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "onboarding_applications" drop column if exists "unpaid_reminder_sent_at";`);
  }
}
