import { afterEach, describe, expect, it, vi } from 'vitest';
import { InMemoryTwoFactorRepository } from '../../../apps/auth/src/mikro-two-factor.repository';
import { InMemoryPasskeyRepository } from '../../../apps/auth/src/passkey.repository';
import {
  PasskeyExistsError,
  PasskeyNotFoundError,
  PasskeyUseCases,
  RECENT_PASSWORD_MS,
  deviceName,
} from '../../../apps/auth/src/passkeys.use-cases';
import { withoutAuthenticator, type StoredTwoFactorEnrolment } from '../../../apps/auth/src/two-factor.repository';
import { hashRecoveryCode } from '../../../apps/auth/src/two-factor.use-cases';
import { PasskeyRejectedError } from '../../../apps/auth/src/webauthn';
import { softwareAuthenticator } from './software-authenticator';

const ORIGIN = 'https://installer.example.com';
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

function build() {
  const mailer = { send: vi.fn(async (_mail: { to: string; subject: string; variables: { passkeyName: string } }) => {}) };
  const activity = { record: vi.fn(async () => {}) };
  const passkeys = new InMemoryPasskeyRepository();
  const enrolments = new InMemoryTwoFactorRepository();
  const useCases = new PasskeyUseCases(
    { resolveAccessToken: (token: string) => ({ id: token.split(':')[0] }) } as never,
    { findByUserId: async (userId: string) => ({ id: `i-${userId}`, userId, email: `${userId}@x.com`, fullName: 'Tunde A', status: 'active' }) } as never,
    { findById: async (id: string) => ({ id, passwordHash: 'h:right' }) } as never,
    { hash: async (v: string) => `h:${v}`, verify: async (v: string, stored: string) => stored === `h:${v}` },
    passkeys, enrolments, mailer as never, activity as never,
    { app: { installerAppUrl: `${ORIGIN}/` } } as never,
  );
  return { useCases, mailer, activity, passkeys, enrolments };
}

async function added(kind?: 'ec' | 'rsa', on = build()) {
  const key = softwareAuthenticator(kind);
  const { recoveryCodes: _shown, ...view } = await on.useCases.finishAdding('u1', key.create(await on.useCases.startAdding('u1', 'right'), ORIGIN), CHROME_MAC);
  return { ...on, key, view };
}

afterEach(() => vi.useRealTimers());

describe('Adding a passkey', () => {
  it('saves it under the browser\'s name, lists it and emails the installer, removal included', async () => {
    const { useCases, view, mailer, activity } = await added();

    expect(view).toEqual({ id: expect.any(String), name: 'Chrome on Mac', createdAt: expect.any(Date), lastUsedAt: null });
    expect(await useCases.list('u1')).toEqual([view]);
    expect(await useCases.list('u2')).toEqual([]);
    expect(mailer.send.mock.calls[0]![0]).toMatchObject({ to: 'u1@x.com', subject: 'A passkey was added to your FleetPro account', variables: { passkeyName: 'Chrome on Mac' } });
    expect(activity.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'installer.passkey.added' }));

    await expect(useCases.remove('u2', view.id)).rejects.toBeInstanceOf(PasskeyNotFoundError);
    await useCases.remove('u1', view.id);
    expect(await useCases.list('u1')).toEqual([]);
    expect(mailer.send.mock.calls[1]![0]).toMatchObject({ subject: 'A passkey was removed from your FleetPro account' });
  });

  it('asks for a verified passkey and excludes the ones already there', async () => {
    const { useCases, key } = await added();
    expect(await useCases.startAdding('u1', 'right')).toMatchObject({
      rp: { id: 'installer.example.com' },
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      excludeCredentials: [{ type: 'public-key', id: key.id }],
      attestation: 'none',
    });
  });

  it('needs the password unless this very session has just used it', async () => {
    vi.useFakeTimers();
    const { useCases } = build();
    await expect(useCases.startAdding('u1:a')).rejects.toMatchObject({ code: 'password_required' });
    await expect(useCases.startAdding('u1:a', 'wrong')).rejects.toMatchObject({ code: 'wrong_password' });

    await useCases.rememberPasswordSignIn('u1', 'u1:a');
    await expect(useCases.startAdding('u1:a')).resolves.toBeDefined();
    await expect(useCases.startAdding('u1:a', '')).rejects.toMatchObject({ code: 'wrong_password' });
    await expect(useCases.startAdding('u1:b')).rejects.toMatchObject({ code: 'password_required' });

    vi.advanceTimersByTime(RECENT_PASSWORD_MS);
    await expect(useCases.startAdding('u1:a')).rejects.toMatchObject({ code: 'password_required' });
  });

  it('refuses a used, expired or other person\'s start', async () => {
    vi.useFakeTimers();
    const { useCases } = build();
    const key = softwareAuthenticator();
    const start = () => useCases.startAdding('u1', 'right');

    const used = key.create(await start(), ORIGIN);
    await useCases.finishAdding('u1', used);
    await expect(useCases.finishAdding('u1', used)).rejects.toMatchObject({ code: 'passkey_expired' });
    await expect(useCases.finishAdding('u2', key.create(await start(), ORIGIN))).rejects.toMatchObject({ code: 'passkey_expired' });
    await expect(useCases.finishAdding('u1', key.create(await start(), ORIGIN))).rejects.toBeInstanceOf(PasskeyExistsError);

    const late = softwareAuthenticator().create(await start(), ORIGIN);
    vi.advanceTimersByTime(5 * 60 * 1000);
    await expect(useCases.finishAdding('u1', late)).rejects.toMatchObject({ code: 'passkey_expired' });
  });

  it.each([
    ['another site', { origin: 'https://evil.example.com' }],
    ['another relying party', { rpId: 'evil.example.com' }],
    ['an unverified person', { flags: 0x41 }],
    ['a sign-in answer', { type: 'webauthn.get' }],
  ])('refuses one made for %s', async (_, bend) => {
    const { useCases } = build();
    const credential = softwareAuthenticator().create(await useCases.startAdding('u1', 'right'), ORIGIN, bend);
    await expect(useCases.finishAdding('u1', credential)).rejects.toBeInstanceOf(PasskeyRejectedError);
    expect(await useCases.list('u1')).toEqual([]);
  });

  it.each([null, {}, { id: 'x' }, { id: 'x', response: { clientDataJSON: 'bm90anNvbg', authenticatorData: 'AA' } }, { id: 1, response: [] }])(
    'refuses a malformed body: %j',
    async (body) => {
      await expect(build().useCases.finishAdding('u1', body)).rejects.toBeInstanceOf(PasskeyRejectedError);
    },
  );
});

describe('Recovery codes shared with the authenticator', () => {
  const add = async (on: ReturnType<typeof build>) =>
    on.useCases.finishAdding('u1', softwareAuthenticator().create(await on.useCases.startAdding('u1', 'right'), ORIGIN));
  const row = (over: Partial<StoredTwoFactorEnrolment>) => ({ ...withoutAuthenticator(null, 'u1', []), ...over });

  it('come with the first passkey only', async () => {
    const kit = build();
    const first = await add(kit);
    expect(first.recoveryCodes).toHaveLength(8);
    expect((await add(kit)).recoveryCodes).toEqual([]);
    expect(await kit.enrolments.findByUserId('u1')).toMatchObject({ confirmedAt: null, recoveryCodeHashes: first.recoveryCodes.map(hashRecoveryCode) });
  });

  it('are not given again when the authenticator already brought them, unless all are used', async () => {
    const kit = build();
    await kit.enrolments.save(row({ secretCiphertext: 's', confirmedAt: new Date(), recoveryCodeHashes: ['a'] }));
    expect((await add(kit)).recoveryCodes).toEqual([]);

    await kit.enrolments.save({ ...(await kit.enrolments.findByUserId('u1'))!, recoveryCodeHashes: [] });
    expect((await add(kit)).recoveryCodes).toHaveLength(8);
    expect(await kit.enrolments.findByUserId('u1')).toMatchObject({ secretCiphertext: 's', confirmedAt: expect.any(Date) });
  });

  it('go with the last passkey, but stay while the authenticator is on', async () => {
    const kit = build();
    const [one, two] = [await add(kit), await add(kit)];
    await kit.useCases.remove('u1', one.id);
    expect((await kit.enrolments.findByUserId('u1'))?.recoveryCodeHashes).toHaveLength(8);
    await kit.useCases.remove('u1', two.id);
    expect((await kit.enrolments.findByUserId('u1'))?.recoveryCodeHashes).toEqual([]);

    await kit.enrolments.save(row({ secretCiphertext: 's', confirmedAt: new Date(), recoveryCodeHashes: ['a'] }));
    await kit.useCases.remove('u1', (await add(kit)).id);
    expect(await kit.enrolments.findByUserId('u1')).toMatchObject({ secretCiphertext: 's', confirmedAt: expect.any(Date), recoveryCodeHashes: ['a'] });
  });
});

it.each([
  [CHROME_MAC, 'Chrome on Mac'],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0', 'Edge on Windows'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1', 'Safari on iPhone'],
  ['Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', 'Chrome on Android'],
  ['<script>', 'Passkey'],
  [undefined, 'Passkey'],
])('names %s', (userAgent, name) => {
  expect(deviceName(userAgent)).toBe(name);
});
