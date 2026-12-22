import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import type {
  LivenessSessionRepository,
  LivenessStatus,
  LivenessSubject,
  StoredLivenessSession,
} from '../../domain/liveness';

type Row = {
  id: string;
  subject_type: LivenessSubject['type'];
  subject_id: string;
  provider: string | null;
  reference: string;
  status: LivenessStatus;
  liveness_score: number | string | null;
  match_score: number | string | null;
  reason: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const COLUMNS = 'id, subject_type, subject_id, provider, reference, status, liveness_score, match_score, reason, created_at, updated_at';

const toNumber = (value: number | string | null) => (value === null ? null : Number(value));

function toSession(row: Row): StoredLivenessSession {
  return {
    id: row.id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    provider: row.provider,
    reference: row.reference,
    status: row.status,
    livenessScore: toNumber(row.liveness_score),
    matchScore: toNumber(row.match_score),
    reason: row.reason,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

@Injectable()
export class MikroLivenessSessionRepository implements LivenessSessionRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async connection() {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork().getConnection();
  }

  async save(session: StoredLivenessSession): Promise<void> {
    const connection = await this.connection();
    await connection.execute(
      `insert into kyc_liveness_sessions (${COLUMNS}) values (?,?,?,?,?,?,?,?,?,?,?)
       on conflict (id) do update set status = excluded.status, liveness_score = excluded.liveness_score,
         match_score = excluded.match_score, reason = excluded.reason, updated_at = excluded.updated_at`,
      [
        session.id,
        session.subjectType,
        session.subjectId,
        session.provider,
        session.reference,
        session.status,
        session.livenessScore,
        session.matchScore,
        session.reason,
        session.createdAt.toISOString(),
        session.updatedAt.toISOString(),
      ],
    );
  }

  async settle(session: StoredLivenessSession): Promise<boolean> {
    const connection = await this.connection();
    const rows = await connection.execute<{ id: string }[]>(
      `update kyc_liveness_sessions set status = ?, liveness_score = ?, match_score = ?, reason = ?, updated_at = ?
       where id = ? and status = 'pending' returning id`,
      [session.status, session.livenessScore, session.matchScore, session.reason, session.updatedAt.toISOString(), session.id],
    );
    return rows.length === 1;
  }

  async findByReference(reference: string): Promise<StoredLivenessSession | null> {
    const connection = await this.connection();
    const [row] = await connection.execute<Row[]>(`select ${COLUMNS} from kyc_liveness_sessions where reference = ?`, [reference]);
    return row ? toSession(row) : null;
  }

  async listForSubject(subject: LivenessSubject): Promise<StoredLivenessSession[]> {
    return this.listForSubjects(subject.type, [subject.id]);
  }

  async listForSubjects(type: LivenessSubject['type'], ids: string[]): Promise<StoredLivenessSession[]> {
    if (ids.length === 0) return [];
    const connection = await this.connection();
    const rows = await connection.execute<Row[]>(
      `select ${COLUMNS} from kyc_liveness_sessions
       where subject_type = ? and subject_id in (${ids.map(() => '?').join(',')})
       order by created_at desc`,
      [type, ...ids],
    );
    return rows.map(toSession);
  }
}
