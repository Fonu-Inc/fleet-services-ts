import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type { KycReviewApplicant, KycReviewCounts } from '@auth/onboarding/domain/kyc-review-applicant';
import type { StoredVehicleCheck } from '@auth/onboarding/domain/onboarding-vehicle-check';
import { toVehicleCheck } from './sql-onboarding-vehicle-check.repository';
import type {
  IdCheckListFilter,
  OwnerOperatorIdCheckRepository,
  StoredOwnerOperatorIdCheck,
} from '@auth/onboarding/domain/owner-operator-id-check';

type Row = Record<string, any>;

const toCheck = (r: Row): StoredOwnerOperatorIdCheck => ({
  id: r.id,
  applicationId: r.application_id,
  documentId: r.document_id,
  applicationReference: r.application_reference,
  outcome: r.outcome,
  reason: r.reason ?? null,
  summary: r.summary,
  identificationType: r.identification_type ?? null,
  identificationNumber: r.identification_number ?? null,
  applicantName: r.applicant_name,
  cardName: r.card_name ?? null,
  registryName: r.registry_name ?? null,
  provider: r.provider ?? null,
  steps: r.steps ?? [],
  fileKey: r.file_key ?? null,
  fileName: r.file_name ?? null,
  mimeType: r.mime_type ?? null,
  email: r.email,
  phone: r.phone,
  verifiedBy: r.verified_by ?? null,
  verifiedAt: r.verified_at ? new Date(r.verified_at) : null,
  createdAt: new Date(r.created_at),
});

const STATE = `case when verified_at is not null or outcome = 'passed' then 'verified'
  when outcome = 'review' then 'manual_review' else 'failed' end`;

/** Papers of a tenant with no onboarding application are grouped by tenant. */
const VEHICLE_SUBJECT = `coalesce(application_id, 'tenant:' || tenant_id)`;
const like = (q: string) => `%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

@Injectable()
export class SqlOwnerOperatorIdCheckRepository implements OwnerOperatorIdCheckRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async sql<T = Row>(query: string, params: unknown[] = []): Promise<T[]> {
    return (await getAuthOrm(this.config.db)).em.fork().getConnection().execute<T[]>(query, params);
  }

  async save(c: StoredOwnerOperatorIdCheck): Promise<void> {
    await this.sql(
      `insert into onboarding_id_checks (id, application_id, document_id, application_reference, outcome, reason, summary,
        identification_type, identification_number, applicant_name, card_name, registry_name, provider, steps,
        file_key, file_name, mime_type, email, phone, verified_by, verified_at, created_at)
      values (?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb,?,?,?,?,?,?::jsonb,?,?)
      on conflict (id) do update set verified_by = excluded.verified_by, verified_at = excluded.verified_at`,
      [c.id, c.applicationId, c.documentId, c.applicationReference, c.outcome, c.reason, c.summary,
        c.identificationType, c.identificationNumber, c.applicantName, c.cardName, c.registryName, c.provider,
        JSON.stringify(c.steps), c.fileKey, c.fileName, c.mimeType, c.email, c.phone, c.verifiedBy ? JSON.stringify(c.verifiedBy) : null, c.verifiedAt, c.createdAt],
    );
  }

  async findById(id: string): Promise<StoredOwnerOperatorIdCheck | null> {
    const [row] = await this.sql('select * from onboarding_id_checks where id = ?', [id]);
    return row ? toCheck(row) : null;
  }

  async latestForApplication(applicationId: string): Promise<StoredOwnerOperatorIdCheck | null> {
    const [row] = await this.sql(
      'select * from onboarding_id_checks where application_id = ? order by created_at desc, id desc limit 1',
      [applicationId],
    );
    return row ? toCheck(row) : null;
  }

  async attemptsForApplication(applicationId: string): Promise<StoredOwnerOperatorIdCheck[]> {
    const rows = await this.sql(
      'select * from onboarding_id_checks where application_id = ? order by created_at desc, id desc',
      [applicationId],
    );
    return rows.map(toCheck);
  }

  /** Both check tables, grouped per application: the ID card is one check, each vehicle another. */
  async listApplicants(filter: IdCheckListFilter, window: number) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.q?.trim()) {
      where.push('(applicant_name ilike ? or email ilike ?)');
      params.push(like(filter.q), like(filter.q));
    }
    if (filter.from) {
      where.push('created_at >= ?');
      params.push(filter.from);
    }
    if (filter.to) {
      where.push('created_at <= ?');
      params.push(filter.to);
    }
    if (filter.applicantType) {
      where.push('applicant_type = ?');
      params.push(filter.applicantType);
    }
    if (filter.applicationId) {
      where.push('application_id = ?');
      params.push(filter.applicationId);
    }
    const statuses = filter.statuses ?? [];
    const wanted = [
      ...(statuses.includes('failed') || statuses.includes('rejected') ? ['failed'] : []),
      ...statuses.filter((s) => s === 'manual_review' || s === 'verified'),
    ];
    const latest = `with attempts as (
        select id, application_id as subject_key, application_id, null::varchar as tenant_id, '' as group_key, outcome, verified_at,
          created_at, applicant_name, email, 'owner_operator'::varchar as applicant_type
        from onboarding_id_checks
        union all
        select id, ${VEHICLE_SUBJECT}, application_id, tenant_id, vehicle_id || ':' || document_type, outcome, verified_at,
          created_at, applicant_name, email, applicant_type
        from onboarding_vehicle_checks
      ), heads as (
        select distinct on (subject_key, group_key) subject_key, ${STATE} as state
        from attempts order by subject_key, group_key, created_at desc, id desc
      ), newest as (
        select distinct on (subject_key) subject_key, application_id, tenant_id, id, applicant_name, email, applicant_type, created_at
        from attempts order by subject_key, created_at desc, id desc
      ), grouped as (
        select n.subject_key, n.application_id, n.tenant_id, n.id, n.applicant_name, n.email, n.applicant_type, n.created_at,
          case when bool_or(h.state = 'failed') then 'failed'
            when bool_or(h.state = 'manual_review') then 'manual_review' else 'verified' end as state
        from newest n join heads h on h.subject_key = n.subject_key
        where exists (select 1 from attempts f where f.subject_key = n.subject_key and f.outcome <> 'passed')
        group by n.subject_key, n.application_id, n.tenant_id, n.id, n.applicant_name, n.email, n.applicant_type, n.created_at
      ), applicants as (select * from grouped${where.length ? ` where ${where.join(' and ')}` : ''})`;
    const statusWhere = statuses.length
      ? wanted.length ? ` where state in (${wanted.map(() => '?').join(',')})` : ' where false'
      : '';
    const [rows, countRows] = await Promise.all([
      this.sql(
        `${latest} select *, count(*) over () as total from applicants${statusWhere} order by created_at desc, id desc limit ?`,
        [...params, ...wanted, window],
      ),
      this.sql<{ state: string; count: string }>(`${latest} select state, count(*) as count from applicants group by state`, params),
    ]);
    const keys = rows.map((r) => r.subject_key as string);
    const applicationIds = rows.filter((r) => r.application_id).map((r) => r.application_id as string);
    const [identityRows, vehicleRows] = keys.length
      ? await Promise.all([
          applicationIds.length
            ? this.sql(`select * from onboarding_id_checks where application_id in (${applicationIds.map(() => '?').join(',')}) order by created_at desc, id desc`, applicationIds)
            : Promise.resolve([]),
          this.sql(`select * from onboarding_vehicle_checks where ${VEHICLE_SUBJECT} in (${keys.map(() => '?').join(',')}) order by created_at desc, id desc`, keys),
        ])
      : [[], []];
    const identity = new Map<string, StoredOwnerOperatorIdCheck[]>();
    for (const row of identityRows) {
      const check = toCheck(row);
      identity.set(check.applicationId, [...(identity.get(check.applicationId) ?? []), check]);
    }
    const vehicles = new Map<string, StoredVehicleCheck[]>();
    for (const row of vehicleRows) {
      const key = row.application_id ?? `tenant:${row.tenant_id}`;
      vehicles.set(key, [...(vehicles.get(key) ?? []), toVehicleCheck(row)]);
    }
    const counts: KycReviewCounts = { failed: 0, manual_review: 0, verified: 0 };
    for (const c of countRows) counts[c.state as keyof KycReviewCounts] = Number(c.count);
    return {
      items: rows.map((row): KycReviewApplicant => ({
        applicationId: row.application_id ?? null,
        tenantId: row.application_id ? null : row.tenant_id,
        applicantType: row.applicant_type,
        identity: row.application_id ? identity.get(row.application_id) ?? [] : [],
        vehicles: vehicles.get(row.subject_key) ?? [],
      })),
      total: rows.length ? Number(rows[0].total) : 0,
      counts,
    };
  }
}
