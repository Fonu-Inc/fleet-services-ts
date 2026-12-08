import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  KycAuditEntry,
  KycAuditLog,
  KycAuditRepository,
} from '../../domain/kyc-audit';

/** Same append-only contract as the table, so tests exercise the real rule. */
@Injectable()
export class InMemoryKycAuditRepository implements KycAuditRepository {
  readonly entries: KycAuditEntry[] = [];

  async append(log: KycAuditLog): Promise<void> {
    this.entries.push({ ...log, id: randomUUID(), createdAt: new Date() });
  }
}
