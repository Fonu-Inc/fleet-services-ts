import { Migration } from '@mikro-orm/migrations';

/** Each vehicle files a licence, a proof of ownership and a roadworthiness certificate, each checked on its own. */
export class Migration20261231130000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "onboarding_vehicle_checks" add column if not exists "document_type" varchar(40) not null default 'vehicle_license';`);
    this.addSql(`create index if not exists "onboarding_vehicle_checks_document_idx" on "onboarding_vehicle_checks" ("vehicle_id", "document_type", "created_at" desc);`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "onboarding_vehicle_checks_document_idx";`);
    this.addSql(`alter table "onboarding_vehicle_checks" drop column if exists "document_type";`);
  }
}
