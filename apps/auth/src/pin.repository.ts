import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';

export type PinResetClaim = { userId: string };

export interface PinRepository {
  findHash(userId: string): Promise<string | null>;
  /** Sets or replaces the PIN, clearing failed attempts and any reset link. */
  save(userId: string, pinHash: string): Promise<void>;
  /** Sets a first PIN; false when there already is one. */
  create(userId: string, pinHash: string): Promise<boolean>;
  /** Null without a PIN. The version retires sign-in challenges issued against an earlier one. */
  findForLogin(userId: string): Promise<{ version: number } | null>;
  /** Counts one try before it is checked; null when the challenge's version is spent. */
  countLoginAttempt(userId: string, version: number): Promise<number | null>;
  /** Moves the version on and clears the count; false when another use got there first. */
  spendLogin(userId: string, version: number): Promise<boolean>;
  remove(userId: string): Promise<void>;
  /** Counts one wrong PIN atomically; the count after it. */
  recordFailure(userId: string): Promise<number>;
  clearFailures(userId: string): Promise<void>;
  /** Replaces any earlier link for the user. */
  saveResetToken(userId: string, tokenHash: string, expiresAt: Date): Promise<void>;
  /** Spends the token; null when unknown, expired or already used. */
  claimResetToken(tokenHash: string, now: Date): Promise<PinResetClaim | null>;
}

export const PIN_REPOSITORY = Symbol('PIN_REPOSITORY');

type PinRow = { pinHash: string | null; loginVersion: number; failedAttempts: number; resetTokenHash: string | null; resetExpiresAt: Date | null };

@Injectable()
export class InMemoryPinRepository implements PinRepository {
  private readonly rows = new Map<string, PinRow>();

  async findHash(userId: string) {
    return this.rows.get(userId)?.pinHash ?? null;
  }

  async save(userId: string, pinHash: string) {
    const loginVersion = this.rows.get(userId)?.loginVersion ?? 0;
    this.rows.set(userId, { pinHash, loginVersion, failedAttempts: 0, resetTokenHash: null, resetExpiresAt: null });
  }

  async create(userId: string, pinHash: string) {
    if (this.rows.get(userId)?.pinHash) return false;
    await this.save(userId, pinHash);
    return true;
  }

  async findForLogin(userId: string) {
    const row = this.rows.get(userId);
    return row?.pinHash ? { version: row.loginVersion } : null;
  }

  async countLoginAttempt(userId: string, version: number) {
    return this.rows.get(userId)?.loginVersion === version ? this.recordFailure(userId) : null;
  }

  async spendLogin(userId: string, version: number) {
    const row = this.rows.get(userId);
    if (row?.loginVersion !== version) return false;
    row.loginVersion += 1;
    row.failedAttempts = 0;
    return true;
  }

  async remove(userId: string) {
    this.rows.delete(userId);
  }

  async recordFailure(userId: string) {
    const row = this.rows.get(userId);
    if (!row) return 0;
    row.failedAttempts += 1;
    return row.failedAttempts;
  }

  async clearFailures(userId: string) {
    const row = this.rows.get(userId);
    if (row) row.failedAttempts = 0;
  }

  async saveResetToken(userId: string, tokenHash: string, expiresAt: Date) {
    const row = this.rows.get(userId) ?? { pinHash: null, loginVersion: 0, failedAttempts: 0, resetTokenHash: null, resetExpiresAt: null };
    this.rows.set(userId, { ...row, resetTokenHash: tokenHash, resetExpiresAt: expiresAt });
  }

  async claimResetToken(tokenHash: string, now: Date) {
    for (const [userId, row] of this.rows) {
      if (row.resetTokenHash !== tokenHash) continue;
      const live = row.resetExpiresAt !== null && row.resetExpiresAt > now;
      row.resetTokenHash = null;
      row.resetExpiresAt = null;
      return live ? { userId } : null;
    }
    return null;
  }
}

@Injectable()
export class MikroPinRepository implements PinRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async findHash(userId: string) {
    const [row] = await this.sql<{ pin_hash: string | null }>(`select pin_hash from auth_user_pins where user_id = ?`, [userId]);
    return row?.pin_hash ?? null;
  }

  async save(userId: string, pinHash: string) {
    await this.sql(
      `insert into auth_user_pins (user_id, pin_hash) values (?, ?)
       on conflict (user_id) do update set pin_hash = excluded.pin_hash, failed_attempts = 0,
         reset_token_hash = null, reset_expires_at = null, updated_at = now()`,
      [userId, pinHash],
    );
  }

  async create(userId: string, pinHash: string) {
    const rows = await this.sql(
      `insert into auth_user_pins (user_id, pin_hash) values (?, ?)
       on conflict (user_id) do update set pin_hash = excluded.pin_hash, failed_attempts = 0,
         reset_token_hash = null, reset_expires_at = null, updated_at = now()
         where auth_user_pins.pin_hash is null
       returning user_id`,
      [userId, pinHash],
    );
    return rows.length > 0;
  }

  async findForLogin(userId: string) {
    const [row] = await this.sql<{ login_version: number }>(
      `select login_version from auth_user_pins where user_id = ? and pin_hash is not null`, [userId]);
    return row ? { version: row.login_version } : null;
  }

  async countLoginAttempt(userId: string, version: number) {
    const [row] = await this.sql<{ failed_attempts: number }>(
      `update auth_user_pins set failed_attempts = failed_attempts + 1, updated_at = now()
       where user_id = ? and login_version = ? returning failed_attempts`,
      [userId, version],
    );
    return row?.failed_attempts ?? null;
  }

  async spendLogin(userId: string, version: number) {
    const rows = await this.sql(
      `update auth_user_pins set login_version = login_version + 1, failed_attempts = 0, updated_at = now()
       where user_id = ? and login_version = ? returning user_id`,
      [userId, version],
    );
    return rows.length > 0;
  }

  async remove(userId: string) {
    await this.sql(`delete from auth_user_pins where user_id = ?`, [userId]);
  }

  async recordFailure(userId: string) {
    const [row] = await this.sql<{ failed_attempts: number }>(
      `update auth_user_pins set failed_attempts = failed_attempts + 1, updated_at = now()
       where user_id = ? returning failed_attempts`,
      [userId],
    );
    return row?.failed_attempts ?? 0;
  }

  async clearFailures(userId: string) {
    await this.sql(`update auth_user_pins set failed_attempts = 0 where user_id = ? and failed_attempts <> 0`, [userId]);
  }

  async saveResetToken(userId: string, tokenHash: string, expiresAt: Date) {
    await this.sql(
      `insert into auth_user_pins (user_id, reset_token_hash, reset_expires_at) values (?, ?, ?)
       on conflict (user_id) do update set reset_token_hash = excluded.reset_token_hash,
         reset_expires_at = excluded.reset_expires_at, updated_at = now()`,
      [userId, tokenHash, expiresAt],
    );
  }

  async claimResetToken(tokenHash: string, now: Date) {
    // Rechecking the hash after the row lock makes a second, concurrent use find nothing.
    const [row] = await this.sql<{ user_id: string; live: boolean }>(
      `with old as (select user_id, reset_expires_at from auth_user_pins where reset_token_hash = ?)
       update auth_user_pins p set reset_token_hash = null, reset_expires_at = null, updated_at = now()
       from old where p.user_id = old.user_id and p.reset_token_hash = ?
       returning p.user_id, old.reset_expires_at > ? as live`,
      [tokenHash, tokenHash, now],
    );
    return row?.live ? { userId: row.user_id } : null;
  }

  private async sql<T = unknown>(query: string, params: unknown[]): Promise<T[]> {
    const orm = await getAuthOrm(this.config.db);
    return orm.em.fork().getConnection().execute<T[]>(query, params);
  }
}
