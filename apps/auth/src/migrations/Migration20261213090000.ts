import { Migration } from '@mikro-orm/migrations';

/** Lease, attempts and delivery live on the row so any pod can pick up a crashed run. */
export class Migration20261213090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create table if not exists kyc_verifications (
      id uuid primary key,
      subject_type varchar(32) not null,
      subject_id varchar(64) not null,
      idempotency_key varchar(128) not null,
      checks jsonb not null default '[]',
      organization_name varchar(200) null,
      contact_full_name varchar(200) null,
      rc_number varchar(40) null,
      tax_identification_number varchar(40) null,
      identification_type varchar(32) null,
      identification_number varchar(64) null,
      identification_number_source varchar(8) null,
      vehicles jsonb not null default '[]',
      identification_document jsonb null,
      ocr_outcome varchar(16) not null default 'not_needed',
      contradiction varchar(300) null,
      state varchar(24) not null default 'queued',
      attempts integer not null default 0,
      next_attempt_at timestamptz null,
      lease_until timestamptz null,
      final_state_saved_at timestamptz null,
      delivered_at timestamptz null,
      delivery_attempts integer not null default 0,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint kyc_verifications_subject_type_check
        check (subject_type in ('onboarding_application', 'installer', 'partner')),
      constraint kyc_verifications_state_check
        check (state in ('queued', 'reading_documents', 'checking', 'waiting_to_retry', 'passed', 'failed', 'needs_review')),
      constraint kyc_verifications_ocr_outcome_check
        check (ocr_outcome in ('not_needed', 'read', 'unavailable', 'unreadable')),
      constraint kyc_verifications_source_check
        check (identification_number_source is null or identification_number_source in ('form', 'ocr')),
      constraint kyc_verifications_source_required
        check ((identification_number is null) = (identification_number_source is null)),
      constraint kyc_verifications_counts_check
        check (attempts >= 0 and delivery_attempts >= 0))`);

    this.addSql('create unique index if not exists kyc_verifications_idempotency_idx on kyc_verifications (idempotency_key)');
    // One verification at a time per subject: two pods starting together must not both win.
    this.addSql("create unique index if not exists kyc_verifications_live_subject_idx on kyc_verifications (subject_type, subject_id) where state not in ('passed', 'failed', 'needs_review')");
    // Claimed by this order; partial on lease_until is null would miss expired leases.
    this.addSql('create index if not exists kyc_verifications_due_idx on kyc_verifications (coalesce(next_attempt_at, created_at))');
    this.addSql('create index if not exists kyc_verifications_subject_idx on kyc_verifications (subject_type, subject_id, created_at desc)');
    this.addSql("create index if not exists kyc_verifications_undelivered_idx on kyc_verifications (final_state_saved_at) where delivered_at is null and state in ('passed', 'failed', 'needs_review')");

    this.addSql(`create table if not exists kyc_verification_results (
      id uuid primary key,
      verification_id uuid not null references kyc_verifications(id) on delete cascade,
      check_name varchar(32) not null,
      reference varchar(64) not null,
      verdict varchar(16) not null,
      provider varchar(32) not null,
      summary varchar(300) not null,
      failure_reason varchar(32) null,
      checked_at timestamptz not null default now(),
      constraint kyc_verification_results_check_name_check
        check (check_name in ('cac_registration', 'tax_identification', 'identity', 'vehicle_registration')),
      constraint kyc_verification_results_verdict_check
        check (verdict in ('match', 'mismatch', 'not_found', 'unavailable')))`);

    // One answer per check and reference: a retry replaces the unavailable one.
    this.addSql('create unique index if not exists kyc_verification_results_key on kyc_verification_results (verification_id, check_name, reference)');
  }

  override async down(): Promise<void> {
    this.addSql('drop table if exists kyc_verification_results');
    this.addSql('drop table if exists kyc_verifications');
  }
}
