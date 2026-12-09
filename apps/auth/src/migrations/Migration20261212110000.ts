import { Migration } from '@mikro-orm/migrations';

export class Migration20261212110000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "kyc_records" add column if not exists "checks" jsonb not null default '[]'::jsonb;`);
    this.addSql(`alter table "kyc_records" add column if not exists "decided_by" jsonb null;`);
    this.addSql(`alter table "kyc_records" add column if not exists "decided_at" timestamptz null;`);
    this.addSql(`create index if not exists "kyc_records_status_idx" on "kyc_records" ("status", "submitted_at" desc);`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "kyc_records_status_idx";`);
    this.addSql(`alter table "kyc_records" drop column if exists "decided_at";`);
    this.addSql(`alter table "kyc_records" drop column if exists "decided_by";`);
    this.addSql(`alter table "kyc_records" drop column if exists "checks";`);
  }
}
