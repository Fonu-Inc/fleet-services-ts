import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PhoneSignInRepository } from '../../apps/auth/src/phone-sign-in.repository';
import { dbEnabled, getConfig, getOrm } from './helper';

describe.skipIf(!dbEnabled)('owner operator sign-in numbers (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const repo = new PhoneSignInRepository({ db: getConfig(), persistence: { backend: 'mikro-orm' } } as never);
  const run = (sql: string, params: unknown[] = []) => orm.em.getConnection().execute(sql, params);

  beforeAll(async () => { orm = await getOrm(); });
  afterAll(async () => { await orm?.close(); });

  async function user(role: string, phone: string | null) {
    const id = randomUUID();
    const [r] = await run('select id from auth_roles where name = ?', [role]);
    await run(`insert into auth_users (id, email, password_hash, role_id, tenant_id, account_status, profile)
      values (?, ?, 'x', ?, ?, 'enabled', ?)`, [id, `${id}@example.test`, r.id, randomUUID(), JSON.stringify({ phoneNumber: phone })]);
    return id;
  }

  it('keeps a +234 copy of an owner operator number and finds the account by it', async () => {
    const id = await user('OWNER_OPERATOR', '0703 111 2233');
    expect(await repo.ownerOperatorId('+2347031112233')).toBe(id);
    await run(`update auth_users set profile = ? where id = ?`, [JSON.stringify({ phoneNumber: '+234 703 111 4455' }), id]);
    expect(await repo.ownerOperatorId('+2347031112233')).toBeNull();
    expect(await repo.ownerOperatorId('+2347031114455')).toBe(id);
  });

  it('refuses a second owner operator on the same number, but not other kinds of account', async () => {
    await user('OWNER_OPERATOR', '08031119988');
    await expect(user('OWNER_OPERATOR', '+2348031119988')).rejects.toThrow('auth_users_sign_in_phone_unique');
    await expect(user('ENTERPRISE_ADMIN', '08031119988')).resolves.toBeTruthy();
  });

  it('counts tries on the live code only, and uses it once', async () => {
    const phone = '+2348061112233';
    await repo.saveCode({ id: randomUUID(), phone, userId: null, codeHash: 'a', expiresAt: new Date(Date.now() + 60_000) });
    const live = randomUUID();
    await repo.saveCode({ id: live, phone, userId: null, codeHash: 'b', expiresAt: new Date(Date.now() + 60_000) });
    expect(await repo.takeAttempt(phone, 2)).toMatchObject({ id: live, codeHash: 'b', attempts: 1 });
    expect(await repo.takeAttempt(phone, 2)).toMatchObject({ attempts: 2 });
    expect(await repo.takeAttempt(phone, 2)).toBeNull();
    expect(await repo.useCode(live)).toBe(true);
    expect(await repo.useCode(live)).toBe(false);
    expect((await repo.sendHistory(phone)).lastHour).toBe(2);
  });
});
