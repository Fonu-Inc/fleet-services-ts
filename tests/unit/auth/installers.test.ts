import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessChangeNotifier, AccessResolver } from '../../../apps/auth/src/access-resolver';
import { AccessNotifyingUserRepository } from '../../../apps/auth/src/access-notifying-user.repository';
import { InMemoryTenantRoleRepository } from '../../../apps/auth/src/in-memory-tenant-role.repository';
import { InMemoryPermissionRemovalRepository } from '../../../apps/auth/src/in-memory-permission-removal.repository';
import { EmailTakenError, ForbiddenError, InviteNotFoundError } from '../../../apps/auth/src/contexts/auth/session';
import { AuthUser } from '../../../apps/auth/src/contexts/auth/session/domain/entities/auth-user.entity';
import { LoginUseCase } from '../../../apps/auth/src/contexts/auth/session/application/use-cases/login.use-case';
import { ValidateInviteUseCase } from '../../../apps/auth/src/contexts/auth/session/application/use-cases/validate-invite.use-case';
import { RegisterInvitedUseCase } from '../../../apps/auth/src/contexts/auth/session/application/use-cases/register-invited.use-case';
import { InMemoryInviteRepository } from '../../../apps/auth/src/contexts/auth/session/infrastructure/in-memory-invite.repository';
import { InMemorySessionStore } from '../../../apps/auth/src/contexts/auth/session/infrastructure/in-memory-session.store';
import { InMemoryUserRepository } from '../../../apps/auth/src/contexts/auth/session/infrastructure/in-memory-user.repository';
import {
  InMemoryInstallationOrderRepository,
  InMemoryInstallerRepository,
} from '../../../apps/auth/src/contexts/installation/infrastructure/persistence/in-memory-installation.repositories';
import { InstallerAccountsAdapter } from '../../../apps/auth/src/contexts/installation/infrastructure/accounts/installer-accounts.adapter';
import { InstallerLoginUseCase } from '../../../apps/auth/src/contexts/installation/application/use-cases/installer-login.use-case';
import { InMemoryTwoFactorRepository } from '../../../apps/auth/src/mikro-two-factor.repository';
import { loginFailureReason } from '../../../apps/auth/src/login-events';
import { PasskeyRefusedError, userHandle } from '../../../apps/auth/src/passkey-sign-in';
import { InMemoryPasskeyRepository } from '../../../apps/auth/src/passkey.repository';
import { withoutAuthenticator } from '../../../apps/auth/src/two-factor.repository';
import { InvalidChallengeError, TwoFactorLogin, challengeBody } from '../../../apps/auth/src/two-factor-login.use-case';
import { InvalidTwoFactorCodeError, hashRecoveryCode } from '../../../apps/auth/src/two-factor.use-cases';
import { readNewPasskey, relyingParty } from '../../../apps/auth/src/webauthn';
import { softwareAuthenticator } from './software-authenticator';
import { PinLogin } from '../../../apps/auth/src/pin-login.use-case';
import { InMemoryPinRepository } from '../../../apps/auth/src/pin.repository';
import { WrongPinError } from '../../../apps/auth/src/pin.use-cases';
import { generateTotpSecret, totpCodeAt } from '@shared/crypto';
import { ManageInstallersUseCases } from '../../../apps/auth/src/contexts/installation/application/use-cases/manage-installers.use-cases';
import { InstallerStateError } from '../../../apps/auth/src/contexts/installation/domain/installer';
import { NigerianAddressError } from '@shared/nigeria';

const STAFF = [
  { id: 'platform', role: 'PLATFORM_ADMIN', tenantId: 'system' },
  { id: 'gov', role: 'GOVERNANCE_OFFICER', tenantId: 'system' },
];

const NEW_INSTALLER = {
  firstName: 'Tunde',
  lastName: 'Akinwale',
  email: 'Tunde@Example.com',
  phoneNumber: '08031234567',
  state: 'Lagos',
  city: 'Ikeja',
  serviceAreas: ['lagos', 'Ogun'],
  capabilities: ['device_installation'],
};

class Ids {
  private n = 0;
  generate() {
    return `id-${++this.n}`;
  }
}

async function harness() {
  const inner = new InMemoryUserRepository();
  for (const s of STAFF) await inner.save({ ...s, email: `${s.id}@co.com`, passwordHash: 'x' });
  const resolver = new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository());
  const bus = { publish: vi.fn(async () => {}) };
  const users = new AccessNotifyingUserRepository(inner, new AccessChangeNotifier(resolver, bus as never));
  const installers = new InMemoryInstallerRepository();
  const orders = new InMemoryInstallationOrderRepository();
  const invites = new InMemoryInviteRepository();
  const sessions = new InMemorySessionStore();
  const notifier = { sendInstallerInviteEmail: vi.fn(async () => {}) };
  const tokens = {
    resolveAccessToken: (t: string) => {
      const s = STAFF.find((x) => x.id === t);
      return s ? { ...s, email: `${s.id}@co.com` } : null;
    },
    issueAccessToken: (u: AuthUser) => `access:${u.id}`,
    issueRefreshToken: (u: AuthUser) => `refresh:${u.id}`,
  };
  const activity = { record: vi.fn(async () => ({})) };
  const ids = new Ids();
  const admin = new ManageInstallersUseCases(
    installers, orders, invites, users, sessions, notifier as never, ids, tokens as never, resolver, activity as never,
  );
  const register = new RegisterInvitedUseCase(
    users, invites, tokens as never, sessions, { hash: async (p: string) => `hashed:${p}` } as never, ids,
    new InstallerAccountsAdapter(installers),
  );
  return { admin, register, installers, orders, invites, sessions, notifier, users, bus, activity };
}

describe('platform admins managing installers', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => {
    h = await harness();
  });

  it('adds an installer as invited and sends the invite to the installer portal', async () => {
    const view = await h.admin.create('platform', NEW_INSTALLER);

    expect(view).toMatchObject({
      code: 'INS-0001',
      fullName: 'Tunde Akinwale',
      email: 'tunde@example.com',
      phoneNumber: '+2348031234567',
      serviceAreas: ['Lagos', 'Ogun'],
      status: 'invited',
      availability: 'not_onboarded',
      maxActiveJobs: 3,
    });
    expect(h.notifier.sendInstallerInviteEmail).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'tunde@example.com', role: 'INSTALLER' }),
    );
    expect(await h.invites.findByEmail('tunde@example.com', 'installer')).toMatchObject({ role: 'INSTALLER', tenantId: 'system' });
    expect(h.activity.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'system.installer.created' }));
  });

  it('canonicalises the state and service areas and refuses ones outside Nigeria', async () => {
    const view = await h.admin.create('platform', { ...NEW_INSTALLER, state: 'Abuja (FCT)', serviceAreas: ['Lagos State', 'ogun'] });
    expect(view).toMatchObject({ state: 'FCT', serviceAreas: ['Lagos', 'Ogun'] });

    await expect(h.admin.create('platform', { ...NEW_INSTALLER, email: 'a@example.com', state: 'Texas' })).rejects.toBeInstanceOf(NigerianAddressError);
    await expect(h.admin.create('platform', { ...NEW_INSTALLER, email: 'b@example.com', serviceAreas: ['Accra'] })).rejects.toBeInstanceOf(NigerianAddressError);
    await expect(h.admin.create('platform', { ...NEW_INSTALLER, email: 'c@example.com', city: '<b>Ikeja</b>' })).rejects.toBeInstanceOf(NigerianAddressError);
    await expect(h.admin.create('platform', { ...NEW_INSTALLER, email: 'd@example.com', city: 'Lekki Phase 1' })).resolves.toMatchObject({ city: 'Lekki Phase 1' });
  });

  // One account per email per app: platform staff can also be installers.
  it('refuses an email already used in the installer app, not one used in another app', async () => {
    await h.admin.create('platform', NEW_INSTALLER);
    await expect(h.admin.create('platform', NEW_INSTALLER)).rejects.toBeInstanceOf(EmailTakenError);
    await expect(h.admin.create('platform', { ...NEW_INSTALLER, email: 'gov@co.com' })).resolves.toMatchObject({ email: 'gov@co.com' });
  });

  it('is closed to staff without the installer permission', async () => {
    await expect(h.admin.list('gov', {})).rejects.toBeInstanceOf(ForbiddenError);
    await expect(h.admin.create('gov', NEW_INSTALLER)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('lists with counters, search, status filter and workload', async () => {
    const tunde = await h.admin.create('platform', NEW_INSTALLER);
    await h.admin.create('platform', { ...NEW_INSTALLER, firstName: 'Ada', email: 'ada@example.com', serviceAreas: ['FCT'] });
    await h.installers.save({ ...(await h.installers.findById(tunde.id))!, status: 'active', maxActiveJobs: 1 });
    await h.orders.save({ id: 'o1', installerId: tunde.id, status: 'assigned' } as never);
    await h.orders.save({ id: 'o2', installerId: tunde.id, status: 'completed' } as never);

    const all = await h.admin.list('platform', {});
    expect(all.summary).toEqual({ total: 2, active: 1, invited: 1, suspended: 0 });
    expect(all.items.find((i) => i.id === tunde.id)).toMatchObject({ activeJobs: 1, jobsCompleted: 1, availability: 'at_capacity' });

    expect((await h.admin.list('platform', { search: 'fct' })).items.map((i) => i.firstName)).toEqual(['Ada']);
    expect((await h.admin.list('platform', { search: 'INS-0001' })).total).toBe(1);
    expect((await h.admin.list('platform', { status: 'active' })).items.map((i) => i.id)).toEqual([tunde.id]);
  });

  it('suspends an active installer: account disabled, sessions ended, access change published', async () => {
    const view = await h.admin.create('platform', NEW_INSTALLER);
    const invite = (await h.invites.findByEmail('tunde@example.com', 'installer'))!;
    const accepted = await h.register.execute({ inviteToken: invite.token, fullName: 'ignored', password: 'StrongPass123!' });
    h.bus.publish.mockClear();

    const suspended = await h.admin.suspend('platform', view.id);

    expect(suspended).toMatchObject({ status: 'suspended', availability: 'unavailable' });
    expect((await h.users.findById(accepted.user.id))?.accountStatus).toBe('disabled');
    expect(await h.sessions.getByRefreshToken(accepted.refreshToken)).toBeNull();
    expect(h.bus.publish).toHaveBeenCalled();

    expect(await h.admin.reactivate('platform', view.id)).toMatchObject({ status: 'active' });
    expect((await h.users.findById(accepted.user.id))?.accountStatus).toBe('enabled');
  });

  it('withdraws the invite of a suspended invitee and sends a fresh one on reactivation', async () => {
    const view = await h.admin.create('platform', NEW_INSTALLER);
    await h.admin.suspend('platform', view.id);
    expect(await h.invites.findByEmail('tunde@example.com', 'installer')).toBeNull();

    expect(await h.admin.reactivate('platform', view.id)).toMatchObject({ status: 'invited' });
    expect(await h.invites.findByEmail('tunde@example.com', 'installer')).not.toBeNull();
    expect(h.notifier.sendInstallerInviteEmail).toHaveBeenCalledTimes(2);
  });

  it('resends an invite only while the installer is invited, and only the newest link works', async () => {
    const view = await h.admin.create('platform', NEW_INSTALLER);
    const first = (await h.invites.findByEmail('tunde@example.com', 'installer'))!.token;

    await h.admin.resendInvite('platform', view.id);

    expect(await h.invites.findByToken(first)).toBeNull();
    await h.admin.suspend('platform', view.id);
    await expect(h.admin.resendInvite('platform', view.id)).rejects.toBeInstanceOf(InstallerStateError);
  });

  it('edits details but keeps the email', async () => {
    const view = await h.admin.create('platform', NEW_INSTALLER);

    const edited = await h.admin.update('platform', view.id, { lastName: 'Bello', maxActiveJobs: 5 });

    expect(edited).toMatchObject({ fullName: 'Tunde Bello', maxActiveJobs: 5, email: 'tunde@example.com' });
  });
});

describe('accepting an installer invite', () => {
  it('creates the installer account in the system tenant and links the record', async () => {
    const h = await harness();
    const view = await h.admin.create('platform', NEW_INSTALLER);
    const invite = (await h.invites.findByEmail('tunde@example.com', 'installer'))!;

    const result = await h.register.execute({ inviteToken: invite.token, fullName: 'Someone Else', password: 'StrongPass123!' });

    expect(result.user).toMatchObject({ role: 'INSTALLER', tenantId: 'system' });
    expect((await h.users.findById(result.user.id))?.profile?.fullName).toBe('Tunde Akinwale');
    expect(await h.installers.findById(view.id)).toMatchObject({ userId: result.user.id, status: 'active' });
  });

  it('needs no name from the installer: the invited one is used, and shown when the invite is checked', async () => {
    const h = await harness();
    await h.admin.create('platform', NEW_INSTALLER);
    const invite = (await h.invites.findByEmail('tunde@example.com', 'installer'))!;

    const checked = await new ValidateInviteUseCase(h.invites, new InstallerAccountsAdapter(h.installers)).execute(invite.token);
    const result = await h.register.execute({ inviteToken: invite.token, password: 'StrongPass123!' });

    expect(checked).toMatchObject({ email: 'tunde@example.com', fullName: 'Tunde Akinwale', partnerName: null });
    expect((await h.users.findById(result.user.id))?.profile?.fullName).toBe('Tunde Akinwale');
  });

  it('refuses an installer invite with no installer waiting on it', async () => {
    const h = await harness();
    await h.invites.save({
      id: 'inv', email: 'x@example.com', role: 'INSTALLER', tenantId: 'system', token: 'tok',
      invitedBy: 'platform', status: 'pending', expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(),
    });

    await expect(h.register.execute({ inviteToken: 'tok', fullName: 'X Y', password: 'StrongPass123!' })).rejects.toBeInstanceOf(
      InviteNotFoundError,
    );
  });

  it('refuses an installer invite naming a customer tenant', async () => {
    const h = await harness();
    await h.invites.save({
      id: 'inv', email: 'x@example.com', role: 'INSTALLER', tenantId: 't1', token: 'tok',
      invitedBy: 'owner', status: 'pending', expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(),
    });

    await expect(h.register.execute({ inviteToken: 'tok', fullName: 'X Y', password: 'StrongPass123!' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

const ORIGIN = 'https://installer.example.com';

describe('installer sign-in', () => {
  function signIn(
    role: string,
    tenantId: string,
    installers: InMemoryInstallerRepository,
    enrolments = new InMemoryTwoFactorRepository(),
    pins = new InMemoryPinRepository(),
    passkeys = new InMemoryPasskeyRepository(),
    settings?: { rememberPasswordSignIn: () => Promise<void> },
  ) {
    const identity = { verifyCredentials: async (email: string) => AuthUser.create({ id: 'u1', email, role, tenantId }) };
    const tokens = { issueAccessToken: () => 'access', issueRefreshToken: () => 'refresh' };
    const login = new LoginUseCase(identity as never, tokens as never, new InMemorySessionStore());
    const users = { findById: async () => ({ id: 'u1', email: credentials.email, passwordHash: 'x', role, tenantId }) };
    const cipher = { encrypt: (s: string) => ({ ciphertext: s }), decrypt: (c: string) => c };
    const config = { adminTwoFactorRequired: false, auth: { jwtSecret: 'challenge-secret' }, app: { installerAppUrl: ORIGIN } };
    const twoFactor = new TwoFactorLogin(login, users as never, enrolments, cipher as never, config as never, passkeys);
    const hasher = { hash: async (v: string) => `h:${v}`, verify: async (v: string, stored: string) => stored === `h:${v}` };
    const pinLogin = new PinLogin(pins, hasher as never, twoFactor, config as never);
    return new InstallerLoginUseCase(login, installers, twoFactor, undefined, pinLogin, settings as never);
  }

  async function enrolled() {
    const enrolments = new InMemoryTwoFactorRepository();
    const secret = generateTotpSecret();
    const now = new Date();
    await enrolments.save({
      userId: 'u1', secretCiphertext: secret, confirmedAt: now, recoveryCodeHashes: [], lastUsedStep: null, version: 1,
      createdAt: now, updatedAt: now,
    });
    return { enrolments, secret };
  }
  const credentials = { email: 'tunde@example.com', password: 'StrongPass123!' };

  async function installerWith(status: 'active' | 'suspended' | 'invited') {
    const installers = new InMemoryInstallerRepository();
    await installers.save({
      id: 'i1', userId: 'u1', partnerId: null, code: 'INS-0001', firstName: 'Tunde', lastName: 'Akinwale', fullName: 'Tunde Akinwale',
      email: credentials.email, phoneNumber: '+2348031234567', team: '', state: null, city: null, serviceAreas: ['Lagos'],
      capabilities: [], photoKey: null, notificationPreferences: null, displayPreferences: null,
      status, maxActiveJobs: 3, lastActivityAt: null,
      createdAt: new Date(), updatedAt: new Date(),
    });
    return installers;
  }

  it('admits an active installer and records the activity', async () => {
    const installers = await installerWith('active');

    const started = await signIn('INSTALLER', 'system', installers).execute(credentials);

    expect(started.kind === 'session' && started.session.user.role).toBe('INSTALLER');
    expect((await installers.findById('i1'))?.lastActivityAt).not.toBeNull();
  });

  const asked = async (flow: ReturnType<typeof signIn>) => {
    const started = await flow.execute({ ...credentials, pinStep: true });
    if (started.kind !== 'enrolment') throw new Error(`expected the two-factor offer, got ${started.kind}`);
    return flow.skipTwoFactor(started.challengeToken);
  };
  const owed = async (flow: ReturnType<typeof signIn>, pinStep: boolean) => {
    const started = await flow.execute({ ...credentials, pinStep });
    if (started.kind !== 'code') throw new Error(`expected a code step, got ${started.kind}`);
    return started;
  };
  const pinAfter = async (step: ReturnType<ReturnType<typeof signIn>['completeTwoFactor']>) => {
    const done = await step;
    if (!('kind' in done)) throw new Error('expected the PIN step, got a session');
    return done;
  };
  const sessionAfter = async (step: ReturnType<ReturnType<typeof signIn>['completeTwoFactor']>) => {
    const done = await step;
    if ('kind' in done) throw new Error('expected a session, got the PIN step');
    return done;
  };

  async function withPasskey(enrolments = new InMemoryTwoFactorRepository()) {
    const passkeys = new InMemoryPasskeyRepository();
    const key = softwareAuthenticator();
    const { credentialId, publicKey } = readNewPasskey(
      key.create({ challenge: 'c', rp: { id: 'installer.example.com' }, user: { id: userHandle('u1') } }, ORIGIN) as never,
      relyingParty(ORIGIN),
    );
    await passkeys.add({ id: 'p1', userId: 'u1', credentialId, publicKey, signCount: 0, name: 'Chrome on Mac', createdAt: new Date(), lastUsedAt: null });
    const existing = await enrolments.findByUserId('u1');
    const hashes = ['aaaaa-bbbbb', 'ccccc-ddddd'].map(hashRecoveryCode);
    await enrolments.save(existing ? { ...existing, recoveryCodeHashes: hashes } : withoutAuthenticator(null, 'u1', hashes));
    return { enrolments, passkeys, key };
  }

  it('has the app choose a PIN the first time, then asks for it, each challenge working once', async () => {
    const installers = await installerWith('active');
    const flow = signIn('INSTALLER', 'system', installers);

    const first = await asked(flow);
    expect(first.step).toBe('set_pin');
    expect((await installers.findById('i1'))?.lastActivityAt).toBeNull();
    expect((await flow.completePin(first.challengeToken, '1234')).user.role).toBe('INSTALLER');
    await expect(flow.completePin(first.challengeToken, '9999')).rejects.toBeInstanceOf(InvalidChallengeError);

    const second = await asked(flow);
    expect(second.step).toBe('pin');
    await flow.completePin(second.challengeToken, '1234');
    await expect(flow.completePin(second.challengeToken, '1234')).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('finishes the challenge on the fifth wrong PIN, even when guesses arrive at once', async () => {
    const pins = new InMemoryPinRepository();
    await pins.save('u1', 'h:1234');
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), undefined, pins);
    const left = (token: string) => flow.completePin(token, '0000').then(() => 'in', (e) => (e instanceof WrongPinError ? e.attemptsLeft : 'over'));

    const one = await asked(flow);
    expect([await left(one.challengeToken), await left(one.challengeToken)]).toEqual([4, 3]);
    await left(one.challengeToken);
    await left(one.challengeToken);
    expect(await left(one.challengeToken)).toBe(0);
    await expect(flow.completePin(one.challengeToken, '1234')).rejects.toBeInstanceOf(InvalidChallengeError);

    const two = await asked(flow);
    const burst = await Promise.all(Array.from({ length: 20 }, () => left(two.challengeToken)));
    expect(burst.filter((r) => typeof r === 'number' && r > 0)).toHaveLength(4);
    await expect(flow.completePin(two.challengeToken, '1234')).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('refuses the PIN step for an installer suspended since the password, and a made-up challenge', async () => {
    const installers = await installerWith('active');
    const flow = signIn('INSTALLER', 'system', installers);
    const started = await asked(flow);
    await installers.save({ ...(await installers.findById('i1'))!, status: 'suspended' });

    await expect(flow.completePin(started.challengeToken, '1234')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(flow.completePin('made.up', '1234')).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('has the app take the code first, then the PIN', async () => {
    const { enrolments, secret } = await enrolled();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments);
    const started = await owed(flow, true);
    expect(started.methods).toEqual(['authenticator']);
    await expect(flow.completeTwoFactor(started.challengeToken, '000000')).rejects.toBeInstanceOf(InvalidTwoFactorCodeError);

    const pin = await pinAfter(flow.completeTwoFactor(started.challengeToken, totpCodeAt(secret, Date.now())));
    expect(pin).toEqual({ kind: 'pin', step: 'set_pin', challengeToken: expect.any(String) });
    expect((await flow.completePin(pin.challengeToken, '1234')).user.role).toBe('INSTALLER');
    await expect(flow.completeTwoFactor(started.challengeToken, totpCodeAt(secret, Date.now()))).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('never lets an owed code be skipped, and takes only a current offer', async () => {
    const { enrolments } = await enrolled();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments);
    for (const pinStep of [true, false]) {
      await expect(flow.skipTwoFactor((await owed(flow, pinStep)).challengeToken)).rejects.toBeInstanceOf(InvalidChallengeError);
    }
    const plain = signIn('INSTALLER', 'system', await installerWith('active'));
    const pin = await asked(plain);
    await expect(plain.skipTwoFactor(pin.challengeToken)).rejects.toBeInstanceOf(InvalidChallengeError);
    await expect(plain.completePin('made.up', '1234')).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('offers the app two-factor without turning it on, and turns it on with a right code', async () => {
    const enrolments = new InMemoryTwoFactorRepository();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments);
    const offer = await flow.execute({ ...credentials, pinStep: true });
    if (offer.kind !== 'enrolment') throw new Error(offer.kind);
    expect(challengeBody(offer)).toEqual({
      twoFactorRequired: true, step: 'enrolment', optional: true, challengeToken: offer.challengeToken,
      enrolment: { secret: offer.secret, otpauthUri: offer.otpauthUri },
    });
    expect((await flow.execute(credentials)).kind).toBe('session');

    await expect(flow.completeTwoFactor(offer.challengeToken, '000000')).rejects.toBeInstanceOf(InvalidTwoFactorCodeError);
    const pin = await pinAfter(flow.completeTwoFactor(offer.challengeToken, totpCodeAt(offer.secret, Date.now())));
    expect(pin.recoveryCodes).toHaveLength(8);
    expect(challengeBody(pin)).toMatchObject({ pinRequired: true, step: 'set_pin', recoveryCodes: pin.recoveryCodes });
    await expect(flow.skipTwoFactor(offer.challengeToken)).rejects.toBeInstanceOf(InvalidChallengeError);
    expect((await owed(flow, false)).methods).toEqual(['authenticator', 'recovery_code']);
  });

  it('gives 15 minutes for the offer and for the PIN after setting up, 5 for the rest', async () => {
    vi.useFakeTimers();
    try {
      const enrolments = new InMemoryTwoFactorRepository();
      const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments);
      const offer = await flow.execute({ ...credentials, pinStep: true });
      if (offer.kind !== 'enrolment') throw new Error(offer.kind);
      vi.advanceTimersByTime(14 * 60_000);
      const pin = await pinAfter(flow.completeTwoFactor(offer.challengeToken, totpCodeAt(offer.secret, Date.now())));
      vi.advanceTimersByTime(14 * 60_000);
      await flow.completePin(pin.challengeToken, '1234');

      const code = await owed(flow, true);
      vi.advanceTimersByTime(6 * 60_000);
      await expect(flow.completeTwoFactor(code.challengeToken, totpCodeAt(offer.secret, Date.now()))).rejects.toBeInstanceOf(InvalidChallengeError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a passkey after the password on the portal, once per challenge', async () => {
    const { enrolments, passkeys, key } = await withPasskey();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments, undefined, passkeys);
    const started = await owed(flow, false);
    expect(started.methods).toEqual(['passkey', 'recovery_code']);
    expect(started.passkey).toMatchObject({ rpId: 'installer.example.com', allowCredentials: [{ type: 'public-key', id: key.id }], userVerification: 'required' });

    const answer = key.get(started.passkey!, ORIGIN);
    const { session, secondFactor } = await flow.completePasskey(started.challengeToken, answer);
    expect([session.user.role, secondFactor]).toEqual(['INSTALLER', 'passkey']);
    expect((await passkeys.listFor('u1'))[0]!.lastUsedAt).toBeInstanceOf(Date);
    await expect(flow.completePasskey(started.challengeToken, answer)).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('lets either answer the same challenge when both are on, and refuses a passkey answer from another sign-in', async () => {
    const both = await enrolled();
    const { enrolments, passkeys, key } = await withPasskey(both.enrolments);
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments, undefined, passkeys);
    const old = await owed(flow, false);
    expect(old.methods).toEqual(['passkey', 'authenticator', 'recovery_code']);
    await sessionAfter(flow.completeTwoFactor(old.challengeToken, totpCodeAt(both.secret, Date.now())));

    const now = await owed(flow, false);
    await expect(flow.completePasskey(now.challengeToken, key.get(old.passkey!, ORIGIN))).rejects.toBeInstanceOf(PasskeyRefusedError);
    expect((await sessionAfter(flow.completeTwoFactor(now.challengeToken, 'aaaaa-bbbbb'))).secondFactor).toBe('recovery_code');
  });

  it('refuses a bad passkey answer, naming the account, without spending the challenge or counting toward an IP block', async () => {
    const { enrolments, passkeys, key } = await withPasskey();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments, undefined, passkeys);
    const { challengeToken, passkey } = await owed(flow, false);
    const genuine = key.get(passkey!, ORIGIN, { signCount: 3 });
    const bad = [
      key.get(passkey!, 'https://evil.example.com'),
      key.get(passkey!, ORIGIN, { rpId: 'evil.example.com' }),
      key.get(passkey!, ORIGIN, { flags: 0x01 }),
      key.get(passkey!, ORIGIN, { type: 'webauthn.create' }),
      key.get(passkey!, ORIGIN, { userHandle: userHandle('u2') }),
      softwareAuthenticator().get(passkey!, ORIGIN),
      ...['AAAA', softwareAuthenticator().get(passkey!, ORIGIN).response.signature, undefined].map((signature) => ({
        ...genuine, response: { ...genuine.response, signature },
      })),
      null, {}, { id: 'x', response: {} },
    ];
    for (const credential of bad) {
      const refused = await flow.completePasskey(challengeToken, credential).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(PasskeyRefusedError);
      expect((refused as PasskeyRefusedError).user.id).toBe('u1');
      expect(loginFailureReason(refused)).toBe('mfa_failed');
    }
    // A security key does not name the account.
    await flow.completePasskey(challengeToken, { ...genuine, response: { ...genuine.response, userHandle: null } });

    const copied = await owed(flow, false);
    await expect(flow.completePasskey(copied.challengeToken, key.get(copied.passkey!, ORIGIN, { signCount: 3 }))).rejects.toBeInstanceOf(PasskeyRefusedError);
  });

  it('has the app ask a passkey-only account for a recovery code, and never takes a passkey there', async () => {
    const { enrolments, passkeys, key } = await withPasskey();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments, undefined, passkeys);
    const started = await owed(flow, true);
    expect(started).toEqual({ kind: 'code', challengeToken: expect.any(String), methods: ['recovery_code'] });

    const portal = await owed(flow, false);
    await expect(flow.completePasskey(started.challengeToken, key.get(portal.passkey!, ORIGIN))).rejects.toBeInstanceOf(InvalidChallengeError);
    expect((await pinAfter(flow.completeTwoFactor(started.challengeToken, 'aaaaa-bbbbb'))).step).toBe('set_pin');
    await expect(flow.completeTwoFactor((await owed(flow, true)).challengeToken, 'aaaaa-bbbbb')).rejects.toBeInstanceOf(InvalidTwoFactorCodeError);
  });

  it('kills a challenge or an offer when the account changes after it', async () => {
    const { enrolments, passkeys, key } = await withPasskey();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments, undefined, passkeys);
    const started = await owed(flow, false);
    const removed = (await passkeys.remove('u1', 'p1'))!;
    await expect(flow.completePasskey(started.challengeToken, key.get(started.passkey!, ORIGIN))).rejects.toBeInstanceOf(InvalidChallengeError);
    await expect(flow.completeTwoFactor(started.challengeToken, 'aaaaa-bbbbb')).rejects.toBeInstanceOf(InvalidChallengeError);

    const offer = await flow.execute({ ...credentials, pinStep: true });
    if (offer.kind !== 'enrolment') throw new Error(offer.kind);
    await passkeys.add(removed);
    await expect(flow.skipTwoFactor(offer.challengeToken)).rejects.toBeInstanceOf(InvalidChallengeError);
    await expect(flow.completeTwoFactor(offer.challengeToken, totpCodeAt(offer.secret, Date.now()))).rejects.toBeInstanceOf(InvalidChallengeError);
  });

  it('still asks for the passkey when its recovery row is missing', async () => {
    const { passkeys, key } = await withPasskey();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), undefined, undefined, passkeys);
    const started = await owed(flow, false);
    expect(started.methods).toEqual(['passkey']);
    expect((await flow.completePasskey(started.challengeToken, key.get(started.passkey!, ORIGIN))).session.user.role).toBe('INSTALLER');
  });

  it('refuses every second step for an installer suspended since the password', async () => {
    const [one, two] = [await withPasskey(), await withPasskey()];
    const installers = await installerWith('active');
    const flow = signIn('INSTALLER', 'system', installers, one.enrolments, undefined, one.passkeys);
    const phone = signIn('INSTALLER', 'system', installers, two.enrolments, undefined, two.passkeys);
    const plain = signIn('INSTALLER', 'system', installers);
    const [portal, app, offer] = [await owed(flow, false), await owed(phone, true), await plain.execute({ ...credentials, pinStep: true })];
    await installers.save({ ...(await installers.findById('i1'))!, status: 'suspended' });

    await expect(flow.completePasskey(portal.challengeToken, one.key.get(portal.passkey!, ORIGIN))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(phone.completeTwoFactor(app.challengeToken, 'ccccc-ddddd')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(plain.skipTwoFactor(offer.kind === 'enrolment' ? offer.challengeToken : '')).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('remembers a portal sign-in, with or without the second step, so a passkey can be added next', async () => {
    const settings = { rememberPasswordSignIn: vi.fn(async () => {}) };
    await signIn('INSTALLER', 'system', await installerWith('active'), undefined, undefined, undefined, settings).execute(credentials);
    expect(settings.rememberPasswordSignIn).toHaveBeenCalledWith('u1', 'access');

    const { enrolments, secret } = await enrolled();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments, undefined, undefined, settings);
    const started = await owed(flow, false);
    expect(settings.rememberPasswordSignIn).toHaveBeenCalledTimes(1);
    await flow.completeTwoFactor(started.challengeToken, totpCodeAt(secret, Date.now()));
    expect(settings.rememberPasswordSignIn).toHaveBeenCalledTimes(2);
  });

  it('asks an enrolled installer for a code before opening a session', async () => {
    const installers = await installerWith('active');
    const { enrolments, secret } = await enrolled();
    const flow = signIn('INSTALLER', 'system', installers, enrolments);

    const started = await flow.execute(credentials);
    expect(started.kind).toBe('code');
    expect((await installers.findById('i1'))?.lastActivityAt).toBeNull();

    const challenge = started.kind === 'code' ? started.challengeToken : '';
    const done = await sessionAfter(flow.completeTwoFactor(challenge, totpCodeAt(secret, Date.now())));
    expect(done.session.user.role).toBe('INSTALLER');
    expect((await installers.findById('i1'))?.lastActivityAt).not.toBeNull();
  });

  it('refuses the code step for an installer suspended since the password step', async () => {
    const installers = await installerWith('active');
    const { enrolments, secret } = await enrolled();
    const flow = signIn('INSTALLER', 'system', installers, enrolments);
    const started = await flow.execute(credentials);
    const installer = await installers.findById('i1');
    await installers.save({ ...installer!, status: 'suspended' });

    const challenge = started.kind === 'code' ? started.challengeToken : '';
    await expect(flow.completeTwoFactor(challenge, totpCodeAt(secret, Date.now()))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('refuses a suspended installer whose account is still enabled', async () => {
    await expect(signIn('INSTALLER', 'system', await installerWith('suspended')).execute(credentials)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('refuses anyone who is not an installer in the system tenant', async () => {
    const installers = await installerWith('active');
    for (const [role, tenant] of [['INSTALLER', 't1'], ['PLATFORM_ADMIN', 'system'], ['OWNER_OPERATOR', 't1']]) {
      await expect(signIn(role, tenant, installers).execute(credentials)).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});
