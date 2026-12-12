import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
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
  email: r.email,
  phone: r.phone,
  verifiedBy: r.verified_by ?? null,
  verifiedAt: r.verified_at ? new Date(r.verified_at) : null,
  createdAt: new Date(r.created_at),
});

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
        identification_type, identification_number, applicant_name, card_name, registry_name, provider, steps, email, phone,
        verified_by, verified_at, created_at)
      values (?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb,?,?,?::jsonb,?,?)
      on conflict (id) do update set verified_by = excluded.verified_by, verified_at = excluded.verified_at`,
      [c.id, c.applicationId, c.documentId, c.applicationReference, c.outcome, c.reason, c.summary,
        c.identificationType, c.identificationNumber, c.applicantName, c.cardName, c.registryName, c.provider,
        JSON.stringify(c.steps), c.email, c.phone, c.verifiedBy ? JSON.stringify(c.verifiedBy) : null, c.verifiedAt, c.createdAt],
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

  async listFailures(filter: IdCheckListFilter, window: number) {
    const where = [`outcome = 'failed'`];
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
    const anyOf = [
      ...(statuses.includes('failed') || statuses.includes('rejected') ? ['verified_at is null'] : []),
      ...(statuses.includes('verified') ? ['verified_at is not null'] : []),
    ];
    const base = `from onboarding_id_checks where ${where.join(' and ')}`;
    const statusWhere = statuses.length ? ` and (${anyOf.length ? anyOf.join(' or ') : 'false'})` : '';
    const [rows, [counts]] = await Promise.all([
      this.sql(`select *, count(*) over () as total ${base}${statusWhere} order by created_at desc, id desc limit ?`, [...params, window]),
      this.sql<{ failed: string; verified: string }>(
        `select count(*) filter (where verified_at is null) as failed, count(*) filter (where verified_at is not null) as verified ${base}`,
        params,
      ),
    ]);
    return {
      items: rows.map(toCheck),
      total: rows.length ? Number(rows[0].total) : 0,
      failed: Number(counts?.failed ?? 0),
      verified: Number(counts?.verified ?? 0),
    };
  }
}
