import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { KybVerificationCheck } from '../../domain/kyc';
import type {
  KycVerificationRepository,
  KycVerificationUpdate,
  NewKycVerification,
} from '../../domain/verification-repository';
import {
  type KycDocumentReference,
  type KycFinalState,
  type KycIdentifier,
  type KycStoredCheckResult,
  type KycSubjectType,
  type KycVerification,
  type KycVerificationState,
  type KycVehicleToCheck,
  type OcrOutcome,
} from '../../domain/verification';

type VerificationRow = {
  id: string;
  subject_type: KycSubjectType;
  subject_id: string;
  idempotency_key: string;
  checks: unknown;
  organization_name: string | null;
  contact_full_name: string | null;
  rc_number: string | null;
  tax_identification_number: string | null;
  identification_type: string | null;
  identification_number: string | null;
  identification_number_source: KycIdentifier['source'] | null;
  vehicles: unknown;
  identification_document: unknown;
  ocr_outcome: OcrOutcome;
  contradiction: string | null;
  state: KycVerificationState;
  attempts: number | string;
  next_attempt_at: Date | string | null;
  lease_until: Date | string | null;
  final_state_saved_at: Date | string | null;
  delivered_at: Date | string | null;
  delivery_attempts: number | string;
  created_at: Date | string;
  updated_at: Date | string;
};

type ResultRow = {
  id: string;
  verification_id: string;
  check_name: KycStoredCheckResult['check'];
  reference: string;
  verdict: KycStoredCheckResult['verdict'];
  provider: string;
  summary: string;
  failure_reason: string | null;
  checked_at: Date | string;
};

const COLUMNS = `id, subject_type, subject_id, idempotency_key, checks, organization_name,
  contact_full_name, rc_number, tax_identification_number, identification_type,
  identification_number, identification_number_source, vehicles, identification_document,
  ocr_outcome, contradiction, state, attempts, next_attempt_at, lease_until,
  final_state_saved_at, delivered_at, delivery_attempts, created_at, updated_at`;

/** Raw SQL like the audit repository: the migration is the only schema artefact. */
@Injectable()
export class MikroKycVerificationRepository implements KycVerificationRepository {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  private async connection() {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork().getConnection();
  }

  async create(
    input: NewKycVerification,
    now: Date,
  ): Promise<KycVerification> {
    const connection = await this.connection();
    const [row] = await connection.execute<VerificationRow[]>(
      `insert into kyc_verifications (${COLUMNS})
       values (?,?,?,?,?::jsonb,?,?,?,?,?,?,?,?::jsonb,?::jsonb,'not_needed',null,'queued',0,?,null,null,null,0,?,?)
       returning ${COLUMNS}`,
      [
        input.id,
        input.subjectType,
        input.subjectId,
        input.idempotencyKey,
        JSON.stringify(input.checks),
        input.organizationName ?? null,
        input.contactFullName ?? null,
        input.rcNumber ?? null,
        input.taxIdentificationNumber ?? null,
        input.identificationType ?? null,
        input.identificationNumber ?? null,
        input.identificationNumber ? 'form' : null,
        JSON.stringify(input.vehicles ?? []),
        input.identificationDocument
          ? JSON.stringify(input.identificationDocument)
          : null,
        now.toISOString(),
        now.toISOString(),
        now.toISOString(),
      ],
    );
    return mapVerification(row);
  }

  async findById(id: string): Promise<KycVerification | null> {
    return this.one(`select ${COLUMNS} from kyc_verifications where id = ?`, [id]);
  }

  async findByIdempotencyKey(key: string): Promise<KycVerification | null> {
    return this.one(
      `select ${COLUMNS} from kyc_verifications where idempotency_key = ?`,
      [key],
    );
  }

  async findLiveForSubject(
    subjectType: KycSubjectType,
    subjectId: string,
  ): Promise<KycVerification | null> {
    return this.one(
      `select ${COLUMNS} from kyc_verifications
       where subject_type = ? and subject_id = ?
         and state not in ('passed','failed','needs_review')
       order by created_at limit 1`,
      [subjectType, subjectId],
    );
  }

  async findLatestForSubject(
    subjectType: KycSubjectType,
    subjectId: string,
  ): Promise<KycVerification | null> {
    return this.one(
      `select ${COLUMNS} from kyc_verifications
       where subject_type = ? and subject_id = ?
       order by created_at desc limit 1`,
      [subjectType, subjectId],
    );
  }

  async claimDue(
    now: Date,
    limit: number,
    leaseMs: number,
  ): Promise<KycVerification[]> {
    const connection = await this.connection();
    const at = now.toISOString();
    const leaseUntil = new Date(now.getTime() + leaseMs).toISOString();
    const rows = await connection.execute<VerificationRow[]>(
      `update kyc_verifications set
         lease_until = ?,
         attempts = case when state in ('passed','failed','needs_review') then attempts else attempts + 1 end,
         delivery_attempts = case when state in ('passed','failed','needs_review') then delivery_attempts + 1 else delivery_attempts end,
         next_attempt_at = case when state in ('passed','failed','needs_review') then next_attempt_at else null end,
         updated_at = ?
       where id in (
         select id from kyc_verifications
         where (lease_until is null or lease_until <= ?)
           and coalesce(next_attempt_at, created_at) <= ?
           and (state not in ('passed','failed','needs_review') or delivered_at is null)
         order by coalesce(next_attempt_at, created_at)
         limit ?
         for update skip locked)
       returning ${COLUMNS}`,
      [leaseUntil, at, at, at, limit],
    );
    return rows.map(mapVerification);
  }

  async claim(
    id: string,
    now: Date,
    leaseMs: number,
  ): Promise<KycVerification | null> {
    const connection = await this.connection();
    const at = now.toISOString();
    const [row] = await connection.execute<VerificationRow[]>(
      `update kyc_verifications set
         lease_until = ?,
         attempts = case when state in ('passed','failed','needs_review') then attempts else attempts + 1 end,
         delivery_attempts = case when state in ('passed','failed','needs_review') then delivery_attempts + 1 else delivery_attempts end,
         next_attempt_at = case when state in ('passed','failed','needs_review') then next_attempt_at else null end,
         updated_at = ?
       where id = ?
         and (lease_until is null or lease_until <= ?)
         and coalesce(next_attempt_at, created_at) <= ?
         and (state not in ('passed','failed','needs_review') or delivered_at is null)
       returning ${COLUMNS}`,
      [new Date(now.getTime() + leaseMs).toISOString(), at, id, at, at],
    );
    return row ? mapVerification(row) : null;
  }

  async update(
    id: string,
    update: KycVerificationUpdate,
    now: Date,
    lease: Date,
  ): Promise<KycVerification | null> {
    const connection = await this.connection();
    const sets: string[] = [];
    const params: unknown[] = [];

    if (update.state !== undefined) {
      sets.push('state = ?');
      params.push(update.state);
    }
    if (update.identificationNumber !== undefined) {
      sets.push('identification_number = ?', 'identification_number_source = ?');
      params.push(
        update.identificationNumber?.value ?? null,
        update.identificationNumber?.source ?? null,
      );
    }
    if (update.ocrOutcome !== undefined) {
      sets.push('ocr_outcome = ?');
      params.push(update.ocrOutcome);
    }
    if (update.contradiction !== undefined) {
      sets.push('contradiction = ?');
      params.push(update.contradiction);
    }
    if (update.nextAttemptAt !== undefined) {
      sets.push('next_attempt_at = ?');
      params.push(update.nextAttemptAt?.toISOString() ?? null);
    }
    if (update.leaseUntil !== undefined) {
      sets.push('lease_until = ?');
      params.push(update.leaseUntil?.toISOString() ?? null);
    }

    sets.push('updated_at = ?');
    // The claim is the write permission: an expired lease changed nothing.
    params.push(now.toISOString(), id, lease.toISOString());

    const [row] = await connection.execute<VerificationRow[]>(
      `update kyc_verifications set ${sets.join(', ')}
       where id = ? and lease_until = ? returning ${COLUMNS}`,
      params,
    );
    return row ? mapVerification(row) : null;
  }

  async saveFinal(
    id: string,
    state: KycFinalState,
    now: Date,
    lease: Date,
  ): Promise<boolean> {
    const connection = await this.connection();
    const at = now.toISOString();
    const rows = await connection.execute<{ id: string }[]>(
      // The lease stays held until the hand-back: one pod delivers a decision.
      `update kyc_verifications
       set state = ?, final_state_saved_at = ?, next_attempt_at = null, updated_at = ?
       where id = ? and final_state_saved_at is null and lease_until = ?
       returning id`,
      [state, at, at, id, lease.toISOString()],
    );
    return rows.length === 1;
  }

  async handBack(id: string, nextAttemptAt: Date, now: Date, lease: Date): Promise<boolean> {
    const connection = await this.connection();
    const rows = await connection.execute<{ id: string }[]>(
      `update kyc_verifications set lease_until = null, attempts = greatest(attempts - 1, 0),
         next_attempt_at = ?, updated_at = ?
       where id = ? and lease_until = ? and state not in ('passed','failed','needs_review')
       returning id`,
      [nextAttemptAt.toISOString(), now.toISOString(), id, lease.toISOString()],
    );
    return rows.length === 1;
  }

  async markDelivered(id: string, now: Date, lease: Date): Promise<boolean> {
    const connection = await this.connection();
    const at = now.toISOString();
    const rows = await connection.execute<{ id: string }[]>(
      `update kyc_verifications
       set delivered_at = ?, lease_until = null, updated_at = ?
       where id = ? and final_state_saved_at is not null and lease_until = ?
       returning id`,
      [at, at, id, lease.toISOString()],
    );
    return rows.length === 1;
  }

  async resultsFor(verificationId: string): Promise<KycStoredCheckResult[]> {
    const connection = await this.connection();
    const rows = await connection.execute<ResultRow[]>(
      `select id, verification_id, check_name, reference, verdict, provider, summary, failure_reason, checked_at
       from kyc_verification_results where verification_id = ? order by checked_at`,
      [verificationId],
    );
    return rows.map(mapResult);
  }

  async saveResults(
    results: readonly KycStoredCheckResult[],
    lease: Date,
  ): Promise<boolean> {
    if (results.length === 0) return true;
    const connection = await this.connection();
    let saved = 0;
    for (const result of results) {
      // The select is the lease check: a stale runner inserts nothing.
      const rows = await connection.execute<{ id: string }[]>(
        `insert into kyc_verification_results
           (id, verification_id, check_name, reference, verdict, provider, summary, failure_reason, checked_at)
         select ?,?,?,?,?,?,?,?,?
         where exists (
           select 1 from kyc_verifications where id = ? and lease_until = ?)
         on conflict (verification_id, check_name, reference) do update set
           verdict = excluded.verdict,
           provider = excluded.provider,
           summary = excluded.summary,
           failure_reason = excluded.failure_reason,
           checked_at = excluded.checked_at
         returning id`,
        [
          result.id,
          result.verificationId,
          result.check,
          result.reference,
          result.verdict,
          result.provider,
          result.summary,
          result.failureReason,
          result.checkedAt.toISOString(),
          result.verificationId,
          lease.toISOString(),
        ],
      );
      saved += rows.length;
    }
    return saved === results.length;
  }

  async clearUnavailable(
    verificationId: string,
    check: KycStoredCheckResult['check'],
    lease: Date,
  ): Promise<void> {
    const connection = await this.connection();
    await connection.execute(
      `delete from kyc_verification_results r
       using kyc_verifications v
       where r.verification_id = ? and r.check_name = ? and r.verdict = 'unavailable'
         and v.id = r.verification_id and v.lease_until = ?`,
      [verificationId, check, lease.toISOString()],
    );
  }

  private async one(
    sql: string,
    params: unknown[],
  ): Promise<KycVerification | null> {
    const connection = await this.connection();
    const [row] = await connection.execute<VerificationRow[]>(sql, params);
    return row ? mapVerification(row) : null;
  }
}

function json<T>(value: unknown): T[] {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  return (Array.isArray(parsed) ? parsed : []) as T[];
}

function optionalJson<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

function date(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}

function mapVerification(row: VerificationRow): KycVerification {
  return {
    id: row.id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    idempotencyKey: row.idempotency_key,
    checks: json<KybVerificationCheck>(row.checks),
    organizationName: row.organization_name,
    contactFullName: row.contact_full_name,
    rcNumber: row.rc_number,
    taxIdentificationNumber: row.tax_identification_number,
    identificationType: row.identification_type,
    identificationNumber:
      row.identification_number && row.identification_number_source
        ? {
            value: row.identification_number,
            source: row.identification_number_source,
          }
        : null,
    vehicles: json<KycVehicleToCheck>(row.vehicles),
    identificationDocument: optionalJson<KycDocumentReference>(
      row.identification_document,
    ),
    ocrOutcome: row.ocr_outcome,
    contradiction: row.contradiction,
    state: row.state,
    attempts: Number(row.attempts),
    nextAttemptAt: date(row.next_attempt_at),
    leaseUntil: date(row.lease_until),
    finalStateSavedAt: date(row.final_state_saved_at),
    deliveredAt: date(row.delivered_at),
    deliveryAttempts: Number(row.delivery_attempts),
    createdAt: date(row.created_at)!,
    updatedAt: date(row.updated_at)!,
  };
}

function mapResult(row: ResultRow): KycStoredCheckResult {
  return {
    id: row.id,
    verificationId: row.verification_id,
    check: row.check_name,
    verdict: row.verdict,
    provider: row.provider,
    reference: row.reference,
    summary: row.summary,
    failureReason: row.failure_reason as KycStoredCheckResult['failureReason'],
    checkedAt: date(row.checked_at)!,
  };
}
