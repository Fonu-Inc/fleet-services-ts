import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import {
  getAuthOrm,
  TwoFactorEnrolmentRecord,
} from './contexts/auth/session/infrastructure/persistence/auth-orm';
import type { CodeAttemptPolicy, StoredTwoFactorEnrolment, TwoFactorRepository } from './two-factor.repository';

@Injectable()
export class MikroTwoFactorRepository implements TwoFactorRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findByUserId(userId: string): Promise<StoredTwoFactorEnrolment | null> {
    const em = await this.em();
    const record = await em.findOne(TwoFactorEnrolmentRecord, { userId });
    if (!record) return null;

    return {
      userId: record.userId,
      secretCiphertext: record.secretCiphertext,
      confirmedAt: record.confirmedAt ?? null,
      recoveryCodeHashes: record.recoveryCodeHashes ?? [],
      lastUsedStep: record.lastUsedStep ?? null,
      version: record.version ?? 0,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  async save(enrolment: StoredTwoFactorEnrolment): Promise<void> {
    const em = await this.em();
    await em.upsert(TwoFactorEnrolmentRecord, { ...enrolment });
  }

  async saveIfVersion(enrolment: StoredTwoFactorEnrolment, expectedVersion: number): Promise<boolean> {
    const em = await this.em();
    const { userId, ...fields } = enrolment;
    const changed = await em.nativeUpdate(TwoFactorEnrolmentRecord, { userId, version: expectedVersion }, fields);
    return changed === 1;
  }

  async deleteByUserId(userId: string): Promise<void> {
    const em = await this.em();
    await em.nativeDelete(TwoFactorEnrolmentRecord, { userId });
  }

  async claimCodeAttempt(userId: string, now: Date, policy: CodeAttemptPolicy): Promise<Date | null> {
    const { limit, cooldownMs, dailyLimit, windowMs } = policy;
    const connection = (await this.em()).getConnection();
    const windowOpen = `failed_codes_since is not null and failed_codes_since > cast(? as timestamptz)`;
    const windowStart = new Date(now.getTime() - windowMs);
    const claimed = await connection.execute<Array<{ user_id: string }>>(
      `update auth_two_factor_enrolments
       set failed_code_count = case when ${windowOpen} then failed_code_count + 1 else 1 end,
           failed_codes_since = case when ${windowOpen} then failed_codes_since else cast(? as timestamptz) end,
           codes_blocked_until = case
             when ${windowOpen} and failed_code_count + 1 >= ? then failed_codes_since + cast(? as integer) * interval '1 millisecond'
             when (case when ${windowOpen} then failed_code_count + 1 else 1 end) % ? = 0 then cast(? as timestamptz)
           end
       where user_id = ? and (codes_blocked_until is null or codes_blocked_until <= ?)
       returning user_id`,
      [
        windowStart,
        windowStart,
        now,
        windowStart,
        dailyLimit,
        windowMs,
        windowStart,
        limit,
        new Date(now.getTime() + cooldownMs),
        userId,
        now,
      ],
    );
    if (claimed.length > 0) return null;
    const [row] = await connection.execute<Array<{ codes_blocked_until: Date | string | null }>>(
      `select codes_blocked_until from auth_two_factor_enrolments where user_id = ?`,
      [userId],
    );
    return row?.codes_blocked_until ? new Date(row.codes_blocked_until) : now;
  }

  async clearCodeAttempts(userId: string): Promise<void> {
    const em = await this.em();
    await em.nativeUpdate(TwoFactorEnrolmentRecord, { userId }, { failedCodeCount: 0, codesBlockedUntil: null, failedCodesSince: null });
  }

  private async em() {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork();
  }
}

@Injectable()
export class InMemoryTwoFactorRepository implements TwoFactorRepository {
  private readonly store = new Map<string, StoredTwoFactorEnrolment>();
  private readonly attempts = new Map<string, { count: number; since: Date; blockedUntil: Date | null }>();

  async findByUserId(userId: string): Promise<StoredTwoFactorEnrolment | null> {
    return this.store.get(userId) ?? null;
  }

  async save(enrolment: StoredTwoFactorEnrolment): Promise<void> {
    this.store.set(enrolment.userId, { ...enrolment });
  }

  async saveIfVersion(enrolment: StoredTwoFactorEnrolment, expectedVersion: number): Promise<boolean> {
    if (this.store.get(enrolment.userId)?.version !== expectedVersion) return false;
    this.store.set(enrolment.userId, { ...enrolment });
    return true;
  }

  async deleteByUserId(userId: string): Promise<void> {
    this.store.delete(userId);
    this.attempts.delete(userId);
  }

  async claimCodeAttempt(userId: string, now: Date, policy: CodeAttemptPolicy): Promise<Date | null> {
    if (!this.store.has(userId)) return now;
    const current = this.attempts.get(userId);
    if (current?.blockedUntil && current.blockedUntil > now) return current.blockedUntil;
    const windowOpen = current !== undefined && current.since.getTime() > now.getTime() - policy.windowMs;
    const count = windowOpen ? current.count + 1 : 1;
    const since = windowOpen ? current.since : now;
    let blockedUntil: Date | null = null;
    if (count >= policy.dailyLimit) blockedUntil = new Date(since.getTime() + policy.windowMs);
    else if (count % policy.limit === 0) blockedUntil = new Date(now.getTime() + policy.cooldownMs);
    this.attempts.set(userId, { count, since, blockedUntil });
    return null;
  }

  async clearCodeAttempts(userId: string): Promise<void> {
    this.attempts.delete(userId);
  }
}
