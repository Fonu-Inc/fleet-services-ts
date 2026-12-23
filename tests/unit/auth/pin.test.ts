import { describe, expect, it, vi } from 'vitest';
import { InvalidRefreshTokenError } from '../../../apps/auth/src/contexts/auth/session/domain/errors/invalid-refresh-token.error';
import { SessionExpiredError } from '../../../apps/auth/src/contexts/auth/session/domain/errors/session-expired.error';
import { InMemoryPinRepository } from '../../../apps/auth/src/pin.repository';
import {
  InvalidPinResetTokenError,
  PIN_RESET_TTL_MS,
  PinNotSetError,
  PinUseCases,
  WrongPinError,
} from '../../../apps/auth/src/pin.use-cases';

const USER = { id: 'user-1', email: 'oo@example.com', tenantId: 't1', role: 'TENANT_ADMIN', accountStatus: 'enabled' };

function build() {
  const pins = new InMemoryPinRepository();
  const sessions = {
    getByRefreshToken: vi.fn(async (token: string) => (token === 'rt-1' ? { id: USER.id, tenantId: USER.tenantId } : null)),
    findSpent: vi.fn(async () => null),
    revokeFamily: vi.fn(async () => {}),
    deleteAllForUser: vi.fn(async () => {}),
  };
  const mailer = { send: vi.fn(async (_mail: { variables: { resetLink: string } }) => {}) };
  const refresh = {
    assertNotIdleTooLong: vi.fn(async () => {}),
    execute: vi.fn(async () => ({ accessToken: 'at-2', refreshToken: 'rt-2', expiresIn: 3600 })),
  };
  const useCases = new PinUseCases(
    { resolveAccessToken: () => ({ id: USER.id }) } as never,
    { findById: async () => USER, findByEmail: async (email: string) => (email === USER.email ? USER : null) } as never,
    sessions as never,
    { hash: async (pin: string) => `h:${pin}`, verify: async (pin: string, stored: string) => stored === `h:${pin}` },
    pins,
    mailer as never,
    { app: { pinResetLink: 'fleetpro://reset-pin', installerPinResetLink: 'fleetproinstaller://reset-pin' } } as never,
    refresh as never,
  );
  return { useCases, pins, sessions, mailer, refresh };
}

async function wrong(useCases: PinUseCases, refreshToken?: string) {
  return useCases.verify('at', '0000', refreshToken).then(() => null, (e: WrongPinError) => e.attemptsLeft);
}

describe('Sign-in PIN', () => {
  it('stores the PIN hashed and checks it', async () => {
    const { useCases, pins } = build();
    await useCases.set('at', '1234');

    expect(await pins.findHash(USER.id)).toBe('h:1234');
    await expect(useCases.verify('at', '1234')).resolves.toBeDefined();
    expect(await useCases.hasPin(USER.id)).toBe(true);
  });

  it('refuses a check when no PIN is set', async () => {
    await expect(build().useCases.verify('at', '1234')).rejects.toBeInstanceOf(PinNotSetError);
  });

  it('counts down wrong PINs and resets the count on a right one', async () => {
    const { useCases } = build();
    await useCases.set('at', '1234');

    expect(await wrong(useCases)).toBe(4);
    expect(await wrong(useCases)).toBe(3);
    await useCases.verify('at', '1234');
    expect(await wrong(useCases)).toBe(4);
  });

  it('ends the saved session on the fifth wrong PIN in a row', async () => {
    const { useCases, sessions } = build();
    await useCases.set('at', '1234');

    for (const left of [4, 3, 2, 1]) expect(await wrong(useCases, 'rt-1')).toBe(left);
    expect(sessions.revokeFamily).not.toHaveBeenCalled();
    expect(await wrong(useCases, 'rt-1')).toBe(0);

    expect(sessions.revokeFamily).toHaveBeenCalledWith('rt-1');
    expect(sessions.deleteAllForUser).not.toHaveBeenCalled();
    expect(await wrong(useCases, 'rt-1')).toBe(4);
  });

  it('ends every session when the refresh token is not the caller\'s', async () => {
    const { useCases, sessions } = build();
    await useCases.set('at', '1234');
    for (let i = 0; i < 5; i += 1) await wrong(useCases, 'someone-else');

    expect(sessions.revokeFamily).not.toHaveBeenCalled();
    expect(sessions.deleteAllForUser).toHaveBeenCalledWith(USER.id);
  });

  it('unlocks a saved session with the right PIN and renews its tokens', async () => {
    const { useCases, refresh } = build();
    await useCases.set('at', '1234');

    await expect(useCases.unlock('rt-1', '1234')).resolves.toEqual({ accessToken: 'at-2', refreshToken: 'rt-2', expiresIn: 3600 });
    expect(refresh.execute).toHaveBeenCalledWith('rt-1');
  });

  it('counts wrong PINs on unlock and ends the session on the fifth', async () => {
    const { useCases, sessions, refresh } = build();
    await useCases.set('at', '1234');
    const attempt = () => useCases.unlock('rt-1', '0000').then(() => null, (e: WrongPinError) => e.attemptsLeft);

    for (const left of [4, 3, 2, 1]) expect(await attempt()).toBe(left);
    expect(await attempt()).toBe(0);
    expect(sessions.revokeFamily).toHaveBeenCalledWith('rt-1');
    expect(refresh.execute).not.toHaveBeenCalled();
  });

  it('refuses an unknown or timed-out session without spending a PIN attempt', async () => {
    const { useCases, pins, refresh } = build();
    await useCases.set('at', '1234');
    await expect(useCases.unlock('gone', '0000')).rejects.toBeInstanceOf(InvalidRefreshTokenError);

    refresh.assertNotIdleTooLong.mockRejectedValueOnce(new SessionExpiredError(90_000));
    await expect(useCases.unlock('rt-1', '0000')).rejects.toBeInstanceOf(SessionExpiredError);
    expect(await pins.recordFailure(USER.id)).toBe(1);
  });

  it('resets the PIN once from the emailed link', async () => {
    const { useCases, mailer } = build();
    await useCases.set('at', '1234');
    await useCases.forgot(USER.email);

    const link = new URL(mailer.send.mock.calls[0]![0].variables.resetLink);
    expect(`${link.protocol}//${link.host}${link.pathname}`).toBe('fleetpro://reset-pin');
    const token = link.searchParams.get('token')!;

    await useCases.reset(token, '4321');
    await expect(useCases.verify('at', '4321')).resolves.toBeDefined();
    await expect(useCases.reset(token, '1111')).rejects.toBeInstanceOf(InvalidPinResetTokenError);
  });

  it('opens the installer app from an installer reset link', async () => {
    const { useCases, mailer } = build();
    await useCases.set('at', '1234');
    await useCases.forgot(USER.email, 'installer');

    expect(mailer.send.mock.calls[0]![0].variables.resetLink).toMatch(/^fleetproinstaller:\/\/reset-pin\?token=/);
  });

  it('refuses an expired reset link', async () => {
    vi.useFakeTimers();
    try {
      const { useCases, mailer } = build();
      await useCases.set('at', '1234');
      await useCases.forgot(USER.email);
      const token = new URL(mailer.send.mock.calls[0]![0].variables.resetLink).searchParams.get('token')!;

      vi.advanceTimersByTime(PIN_RESET_TTL_MS + 1);
      await expect(useCases.reset(token, '4321')).rejects.toBeInstanceOf(InvalidPinResetTokenError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends nothing for an unknown email or an account without a PIN', async () => {
    const { useCases, mailer } = build();
    expect(await useCases.forgot('nobody@example.com')).toBeNull();
    expect(await useCases.forgot(USER.email)).toBeNull();
    expect(mailer.send).not.toHaveBeenCalled();
  });
});
