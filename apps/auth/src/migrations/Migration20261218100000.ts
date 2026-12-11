import { Migration } from '@mikro-orm/migrations';

/** Per-tenant auto-renew preference and price increases waiting for the tenant's signed acceptance. */
export class Migration20261218100000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists "tenant_billing_preferences" (
      "tenant_id" varchar(64) not null,
      "auto_renew" boolean not null default true,
      "updated_by" varchar(64) null,
      "updated_at" timestamptz not null default now(),
      constraint "tenant_billing_preferences_pkey" primary key ("tenant_id")
    );`);

    this.addSql(`create table if not exists "tenant_price_changes" (
      "id" uuid not null default gen_random_uuid(),
      "tenant_id" varchar(64) not null,
      "plan_code" varchar(64) not null,
      "billing_cycle" varchar(16) not null,
      "old_per_device_ngn" int not null,
      "new_per_device_ngn" int not null,
      "status" varchar(16) not null default 'pending',
      "deadline" date not null,
      "demoted_at" timestamptz null,
      "accepted_at" timestamptz null,
      "signer_name" varchar(160) null,
      "signer_user_id" varchar(64) null,
      "signer_ip" varchar(64) null,
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      constraint "tenant_price_changes_pkey" primary key ("id"),
      constraint "tenant_price_changes_status_chk" check ("status" in ('pending', 'accepted', 'withdrawn'))
    );`);
    this.addSql(
      `create unique index if not exists "tenant_price_changes_pending_uq" on "tenant_price_changes" ("tenant_id", "plan_code") where "status" = 'pending';`,
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "tenant_price_changes";`);
    this.addSql(`drop table if exists "tenant_billing_preferences";`);
  }
}
