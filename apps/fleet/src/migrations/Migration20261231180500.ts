import { Migration } from "@mikro-orm/migrations";

/** Driving insights reports sent to each user (their in-app copy) and the per-tenant send runs that stop a resend. */
export class Migration20261231180500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "fleet_driving_reports" (
      "id" varchar(64) primary key,
      "tenant_id" varchar(64) not null,
      "user_id" varchar(64) not null,
      "period" varchar(8) not null,
      "period_from" date not null,
      "period_to" date not null,
      "figures" jsonb not null,
      "created_at" timestamptz not null default now(),
      "read_at" timestamptz null,
      unique ("user_id", "period", "period_from"));`);
    this.addSql(`create index if not exists "fleet_driving_reports_user_idx" on "fleet_driving_reports" ("tenant_id", "user_id", "created_at" desc);`);
    this.addSql(`create table if not exists "fleet_driving_report_runs" (
      "tenant_id" varchar(64) not null,
      "period" varchar(8) not null,
      "period_from" date not null,
      "status" varchar(16) not null default 'pending',
      "attempts" integer not null default 0,
      "last_error" text null,
      "done_at" timestamptz null,
      primary key ("tenant_id", "period", "period_from"));`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "fleet_driving_report_runs";`);
    this.addSql(`drop table if exists "fleet_driving_reports";`);
  }
}
