import { Migration } from "@mikro-orm/migrations";

/** One stored send per tenant and local day, due at 20:00 local; a missed send still runs later. */
export class Migration20261231173000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "fleet_device_insight_jobs" (
      "tenant_id" varchar(64) not null,
      "day" date not null,
      "time_zone" varchar(64) not null,
      "run_at" timestamptz not null,
      "status" varchar(16) not null default 'pending',
      "attempts" integer not null default 0,
      "last_error" text null,
      "done_at" timestamptz null,
      "created_at" timestamptz not null default now(),
      primary key ("tenant_id", "day"));`);
    this.addSql(`create index if not exists "fleet_device_insight_jobs_due_idx" on "fleet_device_insight_jobs" ("run_at") where "status" = 'pending';`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "fleet_device_insight_jobs";`);
  }
}
