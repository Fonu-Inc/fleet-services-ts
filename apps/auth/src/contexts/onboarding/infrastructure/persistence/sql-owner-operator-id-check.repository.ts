import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type {
  IdCheckApplicantCounts,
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
    const statuses = filter.statuses ?? [];
    const wanted = [
      ...(statuses.includes('failed') || statuses.includes('rejected') ? ['failed'] : []),
      ...statuses.filter((s) => s === 'manual_review' || s === 'verified'),
    ];
    const latest = `with latest as (
        select distinct on (c.application_id) c.*, ${STATE} as state
        from onboarding_id_checks c
        where exists (select 1 from onboarding_id_checks f where f.application_id = c.application_id and f.outcome <> 'passed')
        order by c.application_id, c.created_at desc, c.id desc
      ), applicants as (select * from latest${where.length ? ` where ${where.join(' and ')}` : ''})`;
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
    const ids = rows.map((r) => r.application_id as string);
    const attemptRows = ids.length
      ? await this.sql(
          `select * from onboarding_id_checks where application_id in (${ids.map(() => '?').join(',')})
            order by created_at desc, id desc`,
          ids,
        )
      : [];
    const attempts = new Map<string, StoredOwnerOperatorIdCheck[]>();
    for (const row of attemptRows) {
      const check = toCheck(row);
      attempts.set(check.applicationId, [...(attempts.get(check.applicationId) ?? []), check]);
    }
    const counts: IdCheckApplicantCounts = { failed: 0, manual_review: 0, verified: 0 };
    for (const c of countRows) counts[c.state as keyof IdCheckApplicantCounts] = Number(c.count);
    return {
      items: rows.map((row) => {
        const head = toCheck(row);
        return { latest: head, attempts: attempts.get(head.applicationId) ?? [head] };
      }),
      total: rows.length ? Number(rows[0].total) : 0,
      counts,
    };
  }
}
