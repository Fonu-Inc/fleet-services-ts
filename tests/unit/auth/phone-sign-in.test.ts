import { describe, expect, it, vi } from 'vitest';
import { LoginUseCase } from '../../../apps/auth/src/contexts/auth/session/application/use-cases/login.use-case';
import { InMemorySessionStore } from '../../../apps/auth/src/contexts/auth/session/infrastructure/in-memory-session.store';
import { InMemoryUserRepository } from '../../../apps/auth/src/contexts/auth/session/infrastructure/in-memory-user.repository';
import { hashApplicationToken } from '../../../apps/auth/src/contexts/onboarding/domain/onboarding-application.support';
import type { PhoneSignInRepository } from '../../../apps/auth/src/phone-sign-in.repository';
import {
  InvalidPhoneCodeError,
  PhoneCodeCooldownError,
  PhoneSignIn,
  mtnSignInPhone,
} from '../../../apps/auth/src/phone-sign-in.use-case';
import { InvalidChallengeError } from '../../../apps/auth/src/sign-in-challenge';

const PHONE = '+2348031234567';

function memoryRepo(owners: Record<string, string>) {
  type Code = { id: string; phone: string; userId: string | null; codeHash: string; attempts: number; createdAt: number; expiresAt: number; used: boolean };
  const codes: Code[] = [];
  const repo = {
    codes,
    ownerOperatorId: async (phone: string) => owners[phone] ?? null,
    sendHistory: async (phone: string) => {
      const mine = codes.filter((c) => c.phone === phone);
      const last = mine.at(-1);
      return {
        lastHour: mine.filter((c) => c.createdAt > Date.now() - 3600_000).length,
        lastDay: mine.length,
        secondsSinceLast: last ? Math.floor((Date.now() - last.createdAt) / 1000) : null,
      };
    },
    saveCode: async (c: { id: string; phone: string; userId: string | null; codeHash: string; expiresAt: Date }) => {
      for (const old of codes) if (old.phone === c.phone) old.used = true;
      codes.push({ ...c, attempts: 0, createdAt: Date.now(), expiresAt: c.expiresAt.getTime(), used: false });
    },
    takeAttempt: async (phone: string, max: number) => {
      const live = codes.filter((c) => c.phone === phone && !c.used && c.expiresAt > Date.now()).at(-1);
      if (!live || live.attempts >= max) return null;
      live.attempts += 1;
      return { id: live.id, userId: live.userId, codeHash: live.codeHash, attempts: live.attempts };
    },
    useCode: async (id: string) => {
      const code = codes.find((c) => c.id === id);
      if (!code || code.used) return false;
      code.used = true;
      return true;
    },
  };
  return repo;
}

async function build(role = 'OWNER_OPERATOR') {
  const users = new InMemoryUserRepository();
  await users.save({ id: 'oo-1', email: 'oo@example.com', role, tenantId: 't1', passwordHash: 'x' });
  let issued = 0;
  const tokens = { issueAccessToken: () => `access-${++issued}`, issueRefreshToken: () => `refresh-${issued}` };
  const login = new LoginUseCase({} as never, tokens as never, new InMemorySessionStore());
  const repo = memoryRepo({ [PHONE]: 'oo-1' });
  const sms = { send: vi.fn(async () => ({ messageId: null, status: null, providerMessageId: null })) };
  const flow = new PhoneSignIn(repo as unknown as PhoneSignInRepository, users, login, sms as never);
  /** Sends a code and reads it back from the SMS. */
  const code = async () => {
    repo.codes.forEach((c) => { c.createdAt -= 120_000; });
    await flow.sendCode('0803 123 4567');
    return String((sms.send.mock.calls.at(-1) as unknown as [{ otp: string }])[0].otp);
  };
  return { flow, users, repo, sms, code };
}

describe('MTN numbers', () => {
  it('takes any spelling of an MTN number, including Visafone blocks', () => {
    expect(mtnSignInPhone('0803 123 4567')).toBe(PHONE);
    expect(mtnSignInPhone('2348031234567')).toBe(PHONE);
    expect(mtnSignInPhone('+234 702 512 3456')).toBe('+2347025123456');
  });

  it('refuses other networks and things that are not numbers', () => {
    expect(() => mtnSignInPhone('08051234567')).toThrow('Use an MTN number');
    expect(() => mtnSignInPhone('07021234567')).toThrow('Use an MTN number');
    expect(() => mtnSignInPhone('0803abc4567')).toThrow('letters');
  });
});

describe('phone sign-in', () => {
  it('texts a code only to a number with an account, answering both the same', async () => {
    const { flow, sms } = await build();
    expect(await flow.sendCode('08031234567')).toEqual({ expiresInSeconds: 600 });
    expect(sms.send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'sms', to: PHONE, notificationType: 'phone_sign_in_code' }));
    expect(await flow.sendCode('08139999999')).toEqual({ expiresInSeconds: 600 });
    expect(sms.send).toHaveBeenCalledTimes(1);
    await expect(flow.sendCode('08031234567')).rejects.toBeInstanceOf(PhoneCodeCooldownError);
  });

  it('signs in with the code alone, no second step', async () => {
    const { flow, code } = await build();
    const session = await flow.verifyCode(PHONE, await code());
    expect(session).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1', user: { id: 'oo-1' } });
  });

  it('refuses a disabled account even with the right code', async () => {
    const { flow, users, code } = await build();
    await users.save({ ...(await users.findById('oo-1'))!, accountStatus: 'disabled' });
    await expect(flow.verifyCode(PHONE, await code())).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('refuses a wrong code, and retires the code after five tries', async () => {
    const { flow, code } = await build();
    const right = await code();
    const wrong = right === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i += 1) await expect(flow.verifyCode(PHONE, wrong)).rejects.toThrow('The code is incorrect or has expired');
    await expect(flow.verifyCode(PHONE, wrong)).rejects.toThrow('Too many incorrect attempts');
    await expect(flow.verifyCode(PHONE, right)).rejects.toBeInstanceOf(InvalidPhoneCodeError);
  });

  it('uses each code once', async () => {
    const { flow, code } = await build();
    const right = await code();
    await flow.verifyCode(PHONE, right);
    await expect(flow.verifyCode(PHONE, right)).rejects.toBeInstanceOf(InvalidPhoneCodeError);
  });

  it('lets only owner operators in by phone', async () => {
    const { flow, code } = await build('ENTERPRISE_ADMIN');
    await expect(flow.verifyCode(PHONE, await code())).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('never matches a code stored without an account', async () => {
    const { flow, repo } = await build();
    await repo.saveCode({ id: 'x', phone: '+2348139999999', userId: null, codeHash: hashApplicationToken('123456'), expiresAt: new Date(Date.now() + 60_000) });
    await expect(flow.verifyCode('08139999999', '123456')).rejects.toBeInstanceOf(InvalidPhoneCodeError);
  });
});
