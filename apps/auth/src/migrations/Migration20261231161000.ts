import { Migration } from '@mikro-orm/migrations';

/** Papers filed for a vehicle added in the app are checked like onboarding's; their vehicle lives in fleet_vehicles. */
export class Migration20261231161000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "onboarding_vehicle_checks" drop constraint if exists "onboarding_vehicle_checks_vehicle_id_fkey";`);
    this.addSql(`alter table "onboarding_vehicle_checks" add column if not exists "tenant_id" varchar(64) null;`);
    this.addSql(`alter table "onboarding_vehicle_checks" add column if not exists "mismatches" jsonb not null default '[]';`);
    this.addSql(`alter table "onboarding_vehicle_checks" add column if not exists "file_hash" varchar(64) null;`);
    this.addSql(`create index if not exists "onboarding_vehicle_checks_tenant_vehicle_idx" on "onboarding_vehicle_checks" ("tenant_id", "vehicle_id", "document_type", "created_at" desc) where "tenant_id" is not null;`);
    this.addSql(`create index if not exists "onboarding_vehicle_checks_file_hash_idx" on "onboarding_vehicle_checks" ("file_hash") where "file_hash" is not null;`);
    this.addSql(`alter table if exists "fleet_vehicles" add column if not exists "papers_required" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "onboarding_vehicle_checks_file_hash_idx";`);
    this.addSql(`drop index if exists "onboarding_vehicle_checks_tenant_vehicle_idx";`);
    this.addSql(`delete from "onboarding_vehicle_checks" where "tenant_id" is not null;`);
    this.addSql(`alter table "onboarding_vehicle_checks" drop column if exists "file_hash";`);
    this.addSql(`alter table "onboarding_vehicle_checks" drop column if exists "mismatches";`);
    this.addSql(`alter table "onboarding_vehicle_checks" drop column if exists "tenant_id";`);
  }
}
