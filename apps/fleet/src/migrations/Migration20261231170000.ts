import { Migration } from "@mikro-orm/migrations";

/** One end-of-day device insights digest per tenant and local day, stamped when its push and email went out. */
export class Migration20261231170000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "fleet_device_insight_digests" (
      "id" varchar(64) primary key,
      "tenant_id" varchar(64) not null,
      "day" date not null,
      "time_zone" varchar(64) not null,
      "issue_count" integer not null default 0,
      "summary" jsonb not null,
      "created_at" timestamptz not null default now(),
      "published_at" timestamptz null,
      "emailed_at" timestamptz null,
      unique ("tenant_id", "day"));`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "fleet_device_insight_digests";`);
  }
}
