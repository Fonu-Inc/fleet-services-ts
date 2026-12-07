import { Migration } from '@mikro-orm/migrations';

/**
 * The registry trail.
 *
 * Append-only is enforced here rather than trusted to the code: an UPDATE, a
 * DELETE and a TRUNCATE raise, so a future query written against this table
 * cannot quietly rewrite or empty what a vendor said. `check` is spelled
 * `check_name` because it is a reserved word in Postgres and would need
 * quoting everywhere it is used.
 *
 * No column carries a vendor payload, a photograph, a date of birth or a full
 * identifier: `provider_reference` is the masked form, and `verification_id`,
 * `subject_type` and `subject_id` stay null until PR 2 fills them.
 */
export class Migration20261206120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists kyc_audit (
      id uuid primary key,
      created_at timestamptz not null default now(),
      verification_id varchar(64) null,
      subject_type varchar(32) null,
      subject_id varchar(64) null,
      check_name varchar(32) null,
      provider varchar(32) not null,
      outcome varchar(16) not null,
      verdict varchar(16) null,
      provider_reference varchar(64) null,
      latency_ms integer null,
      reason varchar(500) null,
      event varchar(16) not null,
      constraint kyc_audit_subject_type_check
        check (subject_type is null or subject_type in ('application', 'installer', 'partner')),
      constraint kyc_audit_check_name_check
        check (check_name is null or check_name in ('cac_registration', 'tax_identification', 'identity', 'vehicle_registration')),
      constraint kyc_audit_outcome_check
        check (outcome in ('answered', 'failed', 'skipped')),
      constraint kyc_audit_verdict_check
        check (verdict is null or verdict in ('match', 'mismatch', 'not_found', 'unavailable')),
      constraint kyc_audit_event_check
        check (event in ('call', 'switch')),
      constraint kyc_audit_latency_check
        check (latency_ms is null or latency_ms >= 0))`);

    this.addSql('create index if not exists kyc_audit_created_at_idx on kyc_audit (created_at desc)');
    this.addSql('create index if not exists kyc_audit_verification_idx on kyc_audit (verification_id, created_at) where verification_id is not null');
    this.addSql('create index if not exists kyc_audit_subject_idx on kyc_audit (subject_type, subject_id, created_at) where subject_id is not null');
    this.addSql('create index if not exists kyc_audit_provider_idx on kyc_audit (provider, created_at desc)');

    this.addSql(`create or replace function kyc_audit_append_only() returns trigger
      language plpgsql as $$
      begin
        raise exception 'kyc_audit is append-only';
      end $$`);

    this.addSql('drop trigger if exists kyc_audit_no_change on kyc_audit');
    this.addSql(`create trigger kyc_audit_no_change
      before update or delete on kyc_audit
      for each row execute function kyc_audit_append_only()`);

    // A DELETE trigger does not see a TRUNCATE: it is a separate statement-level
    // event. Without this one, `truncate kyc_audit` empties the trail in a
    // single statement the append-only rule never runs for.
    this.addSql('drop trigger if exists kyc_audit_no_truncate on kyc_audit');
    this.addSql(`create trigger kyc_audit_no_truncate
      before truncate on kyc_audit
      for each statement execute function kyc_audit_append_only()`);
  }

  override async down(): Promise<void> {
    this.addSql('drop trigger if exists kyc_audit_no_truncate on kyc_audit');
    this.addSql('drop trigger if exists kyc_audit_no_change on kyc_audit');
    this.addSql('drop function if exists kyc_audit_append_only()');
    this.addSql('drop table if exists kyc_audit');
  }
}
