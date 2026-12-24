import { Injectable } from '@nestjs/common';
import type { LivenessSessionRepository, LivenessSubject, StoredLivenessSession } from '../../domain/liveness';

@Injectable()
export class InMemoryLivenessSessionRepository implements LivenessSessionRepository {
  private readonly rows = new Map<string, StoredLivenessSession>();

  async save(session: StoredLivenessSession): Promise<void> {
    this.rows.set(session.id, { ...session });
  }

  async settle(session: StoredLivenessSession): Promise<boolean> {
    if (this.rows.get(session.id)?.status !== 'pending') return false;
    await this.save(session);
    return true;
  }

  async findByReference(reference: string): Promise<StoredLivenessSession | null> {
    return [...this.rows.values()].find((row) => row.reference === reference) ?? null;
  }

  async listForSubject(subject: LivenessSubject): Promise<StoredLivenessSession[]> {
    return this.listForSubjects(subject.type, [subject.id]);
  }

  async listForSubjects(type: LivenessSubject['type'], ids: string[]): Promise<StoredLivenessSession[]> {
    return [...this.rows.values()]
      .filter((row) => row.subjectType === type && ids.includes(row.subjectId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
}
