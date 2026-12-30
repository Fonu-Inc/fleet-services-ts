import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';

export type StoredPhoneCode = { id: string; userId: string | null; codeHash: string; attempts: number };

/** Sign-in codes sent by SMS, and the owner operator each number belongs to. Postgres only. */
@Injectable()
export class PhoneSignInRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  private async sql<T>(query: string, params: unknown[] = []): Promise<T[]> {
    if (this.config.persistence.backend !== 'mikro-orm') throw new ServiceUnavailableException('Phone sign-in needs the database');
    return (await getAuthOrm(this.config.db)).em.fork().getConnection().execute<T[]>(query, params);
  }

  async ownerOperatorId(phone: string): Promise<string | null> {
    const [row] = await this.sql<{ id: string }>(`select u.id from auth_users u join auth_roles r on r.id = u.role_id
      where u.sign_in_phone = ? and r.name = 'OWNER_OPERATOR'`, [phone]);
    return row?.id ?? null;
  }

  /** Codes asked for this number since each time, and seconds since the newest. */
  async sendHistory(phone: string): Promise<{ lastHour: number; lastDay: number; secondsSinceLast: number | null }> {
    const [row] = await this.sql<{ last_hour: number; last_day: number; since_last: number | null }>(`select
        count(*) filter (where created_at > now() - interval '1 hour')::int last_hour,
        count(*)::int last_day,
        extract(epoch from now() - max(created_at))::int since_last
      from auth_phone_sign_in_codes where phone = ? and created_at > now() - interval '1 day'`, [phone]);
    return { lastHour: row?.last_hour ?? 0, lastDay: row?.last_day ?? 0, secondsSinceLast: row?.since_last ?? null };
  }

  /** A new code retires every earlier one for the number, so only one is ever live. */
  async saveCode(code: { id: string; phone: string; userId: string | null; codeHash: string; expiresAt: Date }): Promise<void> {
    await this.sql('update auth_phone_sign_in_codes set used_at = now() where phone = ? and used_at is null', [code.phone]);
    await this.sql('insert into auth_phone_sign_in_codes (id, phone, user_id, code_hash, expires_at) values (?, ?, ?, ?, ?)',
      [code.id, code.phone, code.userId, code.codeHash, code.expiresAt]);
  }

  /** Counts one try against the live code; null once it is used, expired or out of tries. */
  async takeAttempt(phone: string, maxAttempts: number): Promise<StoredPhoneCode | null> {
    const [row] = await this.sql<{ id: string; user_id: string | null; code_hash: string; attempts: number }>(`update auth_phone_sign_in_codes
      set attempts = attempts + 1
      where id = (select id from auth_phone_sign_in_codes where phone = ? and used_at is null and expires_at > now() order by created_at desc limit 1)
        and attempts < ?
      returning id, user_id, code_hash, attempts`, [phone, maxAttempts]);
    return row ? { id: row.id, userId: row.user_id, codeHash: row.code_hash, attempts: row.attempts } : null;
  }

  /** Of two uses of one code, only the first gets true. */
  async useCode(id: string): Promise<boolean> {
    return (await this.sql('update auth_phone_sign_in_codes set used_at = now() where id = ? and used_at is null returning id', [id])).length > 0;
  }
}
