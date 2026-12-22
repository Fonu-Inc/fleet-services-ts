import { Migration } from '@mikro-orm/migrations';

/** The usage log takes every platform cost, not only SMS and KYC, plus provider invoices, reconciliations and corrections. */
export class Migration20270101002500 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table platform_usage_events
      alter column kind type varchar(24),
      alter column provider type varchar(64),
      alter column provider_reference type varchar(255),
      alter column source_id type varchar(255),
      alter column subject_type type varchar(64),
      alter column subject_id type text,
      alter column units type numeric(18,4),
      alter column outcome drop not null,
      add column if not exists unit_name varchar(24) not null default 'sms_segment',
      add column if not exists actor_type varchar(12) not null default 'system',
      add column if not exists actor_id varchar(128) null,
      add column if not exists paid_from varchar(16) not null default 'subscription',
      add column if not exists wallet_ledger_entry_id varchar(255) null,
      add column if not exists reverses_event_id uuid null references platform_usage_events (id),
      add column if not exists billed_amount_kobo bigint null,
      add column if not exists details jsonb not null default '{}'::jsonb`);

    // The guard lets only outcome change, so it steps aside while the rows already logged are labelled.
    this.addSql('alter table platform_usage_events disable trigger platform_usage_events_no_change');
    this.addSql(`update platform_usage_events
      set unit_name = case when kind = 'kyc' then 'check' else 'sms_segment' end,
          paid_from = case when tenant_id is null then 'fonu' else 'subscription' end`);
    this.addSql('alter table platform_usage_events enable trigger platform_usage_events_no_change');

    this.addSql('alter table platform_usage_events drop constraint if exists platform_usage_events_kind_check');
    this.addSql('alter table platform_usage_events drop constraint if exists platform_usage_events_units_check');
    this.addSql(`alter table platform_usage_events
      add constraint platform_usage_events_kind_check
        check (kind in ('sms', 'kyc', 'whatsapp', 'email', 'storage', 'servers', 'ingest_ip', 'invoice', 'reconciliation')),
      add constraint platform_usage_events_units_check check (units >= 0 or reverses_event_id is not null),
      add constraint platform_usage_events_actor_type_check check (actor_type in ('user', 'system', 'job')),
      add constraint platform_usage_events_paid_from_check check (paid_from in ('subscription', 'm2m_licence', 'tenant_wallet', 'fonu')),
      add constraint platform_usage_events_billed_check check (billed_amount_kobo is null or kind = 'invoice')`);

    this.addSql('create index if not exists platform_usage_events_occurred_idx on platform_usage_events (occurred_at desc)');
    this.addSql('create unique index if not exists platform_usage_events_reverses_idx on platform_usage_events (reverses_event_id) where reverses_event_id is not null');
    this.addSql('create index if not exists platform_usage_events_ledger_idx on platform_usage_events (wallet_ledger_entry_id) where wallet_ledger_entry_id is not null');
  }

  // Forward only: narrowing the table would drop costs already logged, and the log refuses deletes.
  override async down(): Promise<void> {}
}
