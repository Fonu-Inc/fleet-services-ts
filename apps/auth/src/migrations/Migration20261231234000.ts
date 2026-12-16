import { Migration } from '@mikro-orm/migrations';

const PURPOSE = (c: string) => `case
  when upper(regexp_replace(${c}->>'command', '\\s', '', 'g')) like 'SERVER%' then 'server_setup'
  when upper(regexp_replace(${c}->>'command', '\\s', '', 'g')) like 'TIMER%' then 'reporting_interval'
  when upper(regexp_replace(${c}->>'command', '\\s', '', 'g')) like 'HBT%' then 'heartbeat'
  when upper(regexp_replace(${c}->>'command', '\\s', '', 'g')) like 'APN%' then 'apn'
  when upper(regexp_replace(${c}->>'command', '\\s', '', 'g')) ~ '^(PARAM|GPRSSET|STATUS)' then 'settings_read'
  when upper(regexp_replace(${c}->>'command', '\\s', '', 'g')) like 'WHERE%' then 'location'
  when upper(regexp_replace(${c}->>'command', '\\s', '', 'g')) like 'RELAY,1%' then 'engine_cut'
  when upper(regexp_replace(${c}->>'command', '\\s', '', 'g')) like 'RELAY,0%' then 'engine_restore'
  else 'other' end`;

const withPurposes = (list: string) => `(select coalesce(jsonb_agg(case when c->>'purpose' is not null then c else c || jsonb_build_object('purpose', ${PURPOSE('c')}) end order by ord), '[]'::jsonb)
  from jsonb_array_elements(${list}) with ordinality as e(c, ord))`;

/**
 * Command purposes on partner models, per-model setup values, each tracker's latest connection and carrier state,
 * telemetry facts on device checks, and customer notices per unit with their outcome.
 */
export class Migration20261231234000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`update device_partner_models set commands = ${withPurposes('commands')} where jsonb_typeof(commands) = 'array'`);
    this.addSql(`update device_partner_models set pending_revision = jsonb_set(pending_revision, '{commands}', ${withPurposes("pending_revision->'commands'")})
      where pending_revision is not null and jsonb_typeof(pending_revision->'commands') = 'array'`);

    this.addSql(`alter table system_device_models
      add column if not exists interval_moving_seconds integer null,
      add column if not exists interval_parked_seconds integer null,
      add column if not exists heartbeat_minutes integer null,
      add column if not exists apn varchar(100) null`);

    this.addSql(`create table if not exists tracker_connections (
      imei varchar(32) primary key,
      port integer null,
      at timestamptz null,
      on_permanent_port boolean null,
      moved_at timestamptz null,
      move_attempts integer not null default 0,
      last_move_at timestamptz null,
      move_error text null,
      move_alerted_at timestamptz null,
      carrier varchar(16) null,
      carrier_detail varchar(200) null,
      carrier_checked_at timestamptz null,
      carrier_blocked_at timestamptz null,
      carrier_block_reason text null,
      carrier_block_cleared_by varchar(64) null,
      carrier_block_cleared_at timestamptz null,
      carrier_block_cleared_reason text null,
      apn_probe_sent_at timestamptz null,
      apn_reported varchar(100) null,
      updated_at timestamptz not null default now())`);
    this.addSql(`create index if not exists tracker_connections_unmoved_idx on tracker_connections (port) where moved_at is null and on_permanent_port is not true`);

    this.addSql(`alter table installation_device_checks add column if not exists telemetry jsonb null`);

    this.addSql(`create table if not exists installation_unit_notices (
      assignment_id varchar(64) not null,
      kind varchar(32) not null,
      order_id varchar(64) not null,
      status varchar(16) not null,
      attempts integer not null default 0,
      error text null,
      channels jsonb not null default '{}'::jsonb,
      sent_at timestamptz null,
      updated_at timestamptz not null default now(),
      primary key (assignment_id, kind))`);
    this.addSql(`create index if not exists installation_unit_notices_order_idx on installation_unit_notices (order_id)`);
    this.addSql(`insert into installation_unit_notices (assignment_id, kind, order_id, status, attempts, sent_at, updated_at)
      select assignment_id, 'live', order_id, 'sent', 1, notified_at, notified_at from installation_live_notices
      on conflict do nothing`);

    this.addSql(`create table if not exists installation_unit_facts (
      assignment_id varchar(64) primary key,
      order_id varchar(64) not null,
      external_power boolean null,
      at timestamptz null,
      updated_at timestamptz not null default now())`);
    this.addSql(`create index if not exists installation_unit_facts_order_idx on installation_unit_facts (order_id)`);
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists installation_unit_facts');
    this.addSql('drop table if exists installation_unit_notices');
    this.addSql('alter table installation_device_checks drop column if exists telemetry');
    this.addSql('drop table if exists tracker_connections');
    this.addSql(`alter table system_device_models
      drop column if exists interval_moving_seconds, drop column if exists interval_parked_seconds,
      drop column if exists heartbeat_minutes, drop column if exists apn`);
  }
}
