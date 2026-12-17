import { Injectable } from '@nestjs/common';
import type {
  NewKycVerification,
  KycVerificationRepository,
  KycVerificationUpdate,
} from '../../domain/verification-repository';
import {
  type KycFinalState,
  type KycStoredCheckResult,
  type KycSubjectType,
  type KycVerification,
  isFinalState,
} from '../../domain/verification';

/** Same claim and lease rules as the table, so tests exercise the real sweep. */
@Injectable()
export class InMemoryKycVerificationRepository implements KycVerificationRepository {
  private readonly rows = new Map<string, KycVerification>();
  private readonly results = new Map<string, KycStoredCheckResult[]>();

  async create(
    input: NewKycVerification,
    now: Date,
  ): Promise<KycVerification> {
    // The same two unique constraints the table carries, so a race fails here too.
    for (const existing of this.rows.values()) {
      if (existing.idempotencyKey === input.idempotencyKey) {
        throw new Error('a verification already answers this idempotency key');
      }
      if (
        existing.subjectType === input.subjectType &&
        existing.subjectId === input.subjectId &&
        !isFinalState(existing.state)
      ) {
        throw new Error('this subject already has a verification running');
      }
    }

    const row: KycVerification = {
      id: input.id,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      idempotencyKey: input.idempotencyKey,
      checks: [...input.checks],
      organizationName: input.organizationName ?? null,
      contactFullName: input.contactFullName ?? null,
      rcNumber: input.rcNumber ?? null,
      taxIdentificationNumber: input.taxIdentificationNumber ?? null,
      identificationType: input.identificationType ?? null,
      identificationNumber: input.identificationNumber
        ? { value: input.identificationNumber, source: 'form' }
        : null,
      vehicles: [...(input.vehicles ?? [])],
      identificationDocument: input.identificationDocument ?? null,
      ocrOutcome: 'not_needed',
      contradiction: null,
      state: 'queued',
      attempts: 0,
      nextAttemptAt: now,
      leaseUntil: null,
      finalStateSavedAt: null,
      deliveredAt: null,
      deliveryAttempts: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(row.id, row);
    return this.copy(row);
  }

  async findById(id: string): Promise<KycVerification | null> {
    const row = this.rows.get(id);
    return row ? this.copy(row) : null;
  }

  async findByIdempotencyKey(key: string): Promise<KycVerification | null> {
    for (const row of this.rows.values()) {
      if (row.idempotencyKey === key) return this.copy(row);
    }
    return null;
  }

  async findLiveForSubject(
    subjectType: KycSubjectType,
    subjectId: string,
  ): Promise<KycVerification | null> {
    for (const row of this.rows.values()) {
      if (
        row.subjectType === subjectType &&
        row.subjectId === subjectId &&
        !isFinalState(row.state)
      ) {
        return this.copy(row);
      }
    }
    return null;
  }

  async findLatestForSubject(
    subjectType: KycSubjectType,
    subjectId: string,
  ): Promise<KycVerification | null> {
    const rows = [...this.rows.values()]
      .filter(
        (row) => row.subjectType === subjectType && row.subjectId === subjectId,
      )
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
    return rows[0] ? this.copy(rows[0]) : null;
  }

  async claimDue(
    now: Date,
    limit: number,
    leaseMs: number,
  ): Promise<KycVerification[]> {
    const due = [...this.rows.values()]
      .filter((row) => this.canClaim(row, now))
      .sort((left, right) => this.dueAt(left).getTime() - this.dueAt(right).getTime())
      .slice(0, limit);

    for (const row of due) {
      row.leaseUntil = new Date(now.getTime() + leaseMs);
      row.updatedAt = now;
      if (isFinalState(row.state)) row.deliveryAttempts += 1;
      else {
        row.attempts += 1;
        // Cleared so an expired claim of a crashed pod is not mistaken for progress.
        row.nextAttemptAt = null;
      }
    }
    return due.map((row) => this.copy(row));
  }

  async claim(
    id: string,
    now: Date,
    leaseMs: number,
  ): Promise<KycVerification | null> {
    const row = this.rows.get(id);
    if (!row || !this.canClaim(row, now)) return null;

    row.leaseUntil = new Date(now.getTime() + leaseMs);
    row.updatedAt = now;
    if (isFinalState(row.state)) row.deliveryAttempts += 1;
    else {
      row.attempts += 1;
      row.nextAttemptAt = null;
    }
    return this.copy(row);
  }

  async update(
    id: string,
    update: KycVerificationUpdate,
    now: Date,
    lease: Date,
  ): Promise<KycVerification | null> {
    const row = this.rows.get(id);
    if (!row || !this.holds(row, lease)) return null;
    Object.assign(row, update, { updatedAt: now });
    return this.copy(row);
  }

  async saveFinal(
    id: string,
    state: KycFinalState,
    now: Date,
    lease: Date,
  ): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.finalStateSavedAt || !this.holds(row, lease)) return false;
    row.state = state;
    row.finalStateSavedAt = now;
    row.nextAttemptAt = null;
    // The lease stays held until the hand-back: one pod delivers a decision.
    row.updatedAt = now;
    return true;
  }

  async handBack(id: string, nextAttemptAt: Date, now: Date, lease: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || isFinalState(row.state) || !this.holds(row, lease)) return false;
    row.leaseUntil = null;
    row.attempts = Math.max(row.attempts - 1, 0);
    row.nextAttemptAt = nextAttemptAt;
    row.updatedAt = now;
    return true;
  }

  async markDelivered(id: string, now: Date, lease: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || !this.holds(row, lease)) return false;
    row.deliveredAt = now;
    row.leaseUntil = null;
    row.updatedAt = now;
    return true;
  }

  async resultsFor(verificationId: string): Promise<KycStoredCheckResult[]> {
    return (this.results.get(verificationId) ?? []).map((result) => ({
      ...result,
    }));
  }

  async saveResults(
    results: readonly KycStoredCheckResult[],
    lease: Date,
  ): Promise<boolean> {
    const lost = results.some((result) => {
      const row = this.rows.get(result.verificationId);
      return !row || !this.holds(row, lease);
    });
    if (lost) return false;

    for (const result of results) {
      const stored = this.results.get(result.verificationId) ?? [];
      const at = stored.findIndex(
        (entry) =>
          entry.check === result.check && entry.reference === result.reference,
      );
      if (at === -1) stored.push({ ...result });
      else stored[at] = { ...result };
      this.results.set(result.verificationId, stored);
    }
    return true;
  }

  async clearUnavailable(
    verificationId: string,
    check: KycStoredCheckResult['check'],
    lease: Date,
  ): Promise<void> {
    const row = this.rows.get(verificationId);
    if (!row || !this.holds(row, lease)) return;

    const stored = this.results.get(verificationId) ?? [];
    this.results.set(
      verificationId,
      stored.filter(
        (entry) => entry.check !== check || entry.verdict !== 'unavailable',
      ),
    );
  }

  private holds(row: KycVerification, lease: Date): boolean {
    return row.leaseUntil?.getTime() === lease.getTime();
  }

  private canClaim(row: KycVerification, now: Date): boolean {
    if (row.leaseUntil && row.leaseUntil.getTime() > now.getTime()) return false;
    if (isFinalState(row.state)) {
      return row.deliveredAt === null && this.dueAt(row).getTime() <= now.getTime();
    }
    return this.dueAt(row).getTime() <= now.getTime();
  }

  private dueAt(row: KycVerification): Date {
    if (isFinalState(row.state)) {
      return row.nextAttemptAt ?? row.finalStateSavedAt ?? row.createdAt;
    }
    return row.nextAttemptAt ?? row.createdAt;
  }

  private copy(row: KycVerification): KycVerification {
    return { ...row, checks: [...row.checks], vehicles: [...row.vehicles] };
  }
}