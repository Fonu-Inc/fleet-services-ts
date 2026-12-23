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
import { InvalidChallengeError, TwoFactorLogin } from '../../../apps/auth/src/two-factor-login.use-case';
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

  it('shows an installer who set themselves unavailable as unavailable, even with room for work', async () => {
    const tunde = await h.admin.create('platform', NEW_INSTALLER);
    const stored = (await h.installers.findById(tunde.id))!;
    const go = (availability: 'available' | 'unavailable') => h.installers.setAvailability({
      id: randomUUID(), installerId: tunde.id, availability, changedAt: new Date(), changedBy: { id: 'u', name: 'Tunde', role: 'INSTALLER' },
    });
    await go('unavailable');
    expect(await h.admin.get('platform', tunde.id)).toMatchObject({ status: 'invited', availability: 'not_onboarded', onlineStatus: null });

    // A save from a copy read before the switch must not bring the old status back.
    await h.installers.save({ ...stored, status: 'active' });
    expect(await h.admin.get('platform', tunde.id)).toMatchObject({
      availability: 'unavailable', onlineStatus: 'offline', onlineStatusChangedAt: expect.any(String),
    });

    await go('available');
    expect(await h.admin.get('platform', tunde.id)).toMatchObject({ availability: 'available', onlineStatus: 'online' });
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

describe('installer sign-in', () => {
  function signIn(
    role: string,
    tenantId: string,
    installers: InMemoryInstallerRepository,
    enrolments = new InMemoryTwoFactorRepository(),
    pins = new InMemoryPinRepository(),
  ) {
    const identity = { verifyCredentials: async (email: string) => AuthUser.create({ id: 'u1', email, role, tenantId }) };
    const tokens = { issueAccessToken: () => 'access', issueRefreshToken: () => 'refresh' };
    const login = new LoginUseCase(identity as never, tokens as never, new InMemorySessionStore());
    const users = { findById: async () => ({ id: 'u1', email: credentials.email, passwordHash: 'x', role, tenantId }) };
    const cipher = { encrypt: (s: string) => ({ ciphertext: s }), decrypt: (c: string) => c };
    const config = { adminTwoFactorRequired: false, auth: { jwtSecret: 'challenge-secret' } };
    const twoFactor = new TwoFactorLogin(login, users as never, enrolments, cipher as never, config as never);
    const hasher = { hash: async (v: string) => `h:${v}`, verify: async (v: string, stored: string) => stored === `h:${v}` };
    const pinLogin = new PinLogin(pins, hasher as never, twoFactor, config as never);
    return new InstallerLoginUseCase(login, installers, twoFactor, undefined, pinLogin);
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
      capabilities: [], photoKey: null, notificationPreferences: null, displayPreferences: null, availability: "available", availabilityChangedAt: null,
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
    if (started.kind !== 'pin') throw new Error(`expected a PIN step, got ${started.kind}`);
    return started;
  };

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

  it('still asks for the authenticator code when it is on, PIN step or not', async () => {
    const { enrolments } = await enrolled();
    const flow = signIn('INSTALLER', 'system', await installerWith('active'), enrolments);
    expect((await flow.execute({ ...credentials, pinStep: true })).kind).toBe('code');
  });

  it('asks an enrolled installer for a code before opening a session', async () => {
    const installers = await installerWith('active');
    const { enrolments, secret } = await enrolled();
    const flow = signIn('INSTALLER', 'system', installers, enrolments);

    const started = await flow.execute(credentials);
    expect(started.kind).toBe('code');
    expect((await installers.findById('i1'))?.lastActivityAt).toBeNull();

    const challenge = started.kind === 'code' ? started.challengeToken : '';
    const done = await flow.completeTwoFactor(challenge, totpCodeAt(secret, Date.now()));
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
