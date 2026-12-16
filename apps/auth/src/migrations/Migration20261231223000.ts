import { Migration } from '@mikro-orm/migrations';

/** One row per platform SMS and per KYC provider call, for monthly reconciliation. Only outcome may change. */
export class Migration20261231223000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists platform_usage_events (
      id uuid primary key,
      occurred_at timestamptz not null,
      kind varchar(8) not null,
      purpose varchar(64) not null,
      tenant_id varchar(64) null,
      subject_type varchar(32) null,
      subject_id varchar(64) null,
      licence_period_id uuid null,
      provider varchar(32) not null,
      provider_reference varchar(128) null,
      units integer not null,
      recipient_network varchar(16) null,
      outcome varchar(32) not null,
      is_retry boolean not null default false,
      source_id varchar(160) not null,
      created_at timestamptz not null default now(),
      constraint platform_usage_events_source_key unique (source_id),
      constraint platform_usage_events_kind_check check (kind in ('sms', 'kyc')),
      constraint platform_usage_events_units_check check (units >= 0))`);

    this.addSql('create index if not exists platform_usage_events_tenant_idx on platform_usage_events (tenant_id, occurred_at) where tenant_id is not null');
    this.addSql('create index if not exists platform_usage_events_licence_idx on platform_usage_events (licence_period_id) where licence_period_id is not null');
    this.addSql('create index if not exists platform_usage_events_kind_idx on platform_usage_events (kind, provider, occurred_at)');
    this.addSql('create index if not exists platform_usage_events_reference_idx on platform_usage_events (kind, provider, provider_reference)');
    this.addSql('create index if not exists platform_usage_events_subject_idx on platform_usage_events (kind, purpose, subject_type, subject_id, occurred_at) where subject_id is not null');

    this.addSql(`create or replace function platform_usage_events_guard() returns trigger
      language plpgsql as $$
      begin
        if tg_op = 'UPDATE' and (to_jsonb(new) - 'outcome') = (to_jsonb(old) - 'outcome') then
          return new;
        end if;
        raise exception 'platform_usage_events is append-only: only outcome may change';
      end $$`);
    this.addSql('drop trigger if exists platform_usage_events_no_change on platform_usage_events');
    this.addSql(`create trigger platform_usage_events_no_change
      before update or delete on platform_usage_events
      for each row execute function platform_usage_events_guard()`);
    this.addSql('drop trigger if exists platform_usage_events_no_truncate on platform_usage_events');
    this.addSql(`create trigger platform_usage_events_no_truncate
      before truncate on platform_usage_events
      for each statement execute function platform_usage_events_guard()`);

    this.addSql('create index if not exists onboarding_verification_codes_destination_idx on onboarding_verification_codes (channel, destination, created_at)');
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists onboarding_verification_codes_destination_idx');
    this.addSql('drop trigger if exists platform_usage_events_no_truncate on platform_usage_events');
    this.addSql('drop trigger if exists platform_usage_events_no_change on platform_usage_events');
    this.addSql('drop function if exists platform_usage_events_guard()');
    this.addSql('drop table if exists platform_usage_events');
  }
}
