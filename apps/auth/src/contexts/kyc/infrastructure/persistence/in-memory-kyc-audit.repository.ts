import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  KycAuditEntry,
  KycAuditLog,
  KycAuditRepository,
} from '../../domain/kyc-audit';

/**
 * The trail, in a list.
 *
 * Used by the in-memory backend and by tests. It keeps the same append-only
 * contract as the table — there is no way to change a row — so a test that
 * passes here is testing the same rule the trigger enforces.
 */
@Injectable()
export class InMemoryKycAuditRepository implements KycAuditRepository {
  readonly entries: KycAuditEntry[] = [];

  async append(log: KycAuditLog): Promise<void> {
    this.entries.push({ ...log, id: randomUUID(), createdAt: new Date() });
  }
}
