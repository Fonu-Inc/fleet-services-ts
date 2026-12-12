import { Migration } from '@mikro-orm/migrations';

/** The review queue pages newest first and the email prefilter tops up by updated_at every 30 s. */
export class Migration20261223140000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create index if not exists "onboarding_applications_created_at_idx" on "onboarding_applications" ("created_at" desc);`);
    this.addSql(`create index if not exists "onboarding_applications_updated_at_idx" on "onboarding_applications" ("updated_at");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "onboarding_applications_updated_at_idx";`);
    this.addSql(`drop index if exists "onboarding_applications_created_at_idx";`);
  }
}
