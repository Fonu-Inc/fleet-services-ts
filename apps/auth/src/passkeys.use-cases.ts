import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AppConfigService } from '@shared/config';
import { errorMessage, orFallback } from '@shared/errors';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { MailerService } from '@shared/mailer';
import { Role } from '@shared/rbac';
import { ActivityLogService } from './activity-log.service';
import { PASSWORD_HASHER, TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { PasswordHasher } from './contexts/auth/session/domain/ports/password-hasher.port';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { currentInstaller } from './contexts/installation/application/use-cases/support/current-installer';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from './contexts/installation/domain/installer.repository';
import { userHandle } from './passkey-sign-in';
import { PASSKEY_REPOSITORY, type PasskeyRepository, type StoredPasskey } from './passkey.repository';
import {
  PASSKEY_ADDED_EMAIL_TEMPLATE,
  PASSKEY_ADDED_SUBJECT,
  PASSKEY_REMOVED_EMAIL_TEMPLATE,
  PASSKEY_REMOVED_SUBJECT,
} from './templates/passkey-changed.template';
import {
  TWO_FACTOR_REPOSITORY,
  isTwoFactorActive,
  withoutAuthenticator,
  type TwoFactorRepository,
} from './two-factor.repository';
import { hashRecoveryCode, mintRecoveryCodes } from './two-factor.use-cases';
import { answeredChallenge, readCredential, readNewPasskey, relyingParty } from './webauthn';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** How long after a password sign-in a passkey can be added without typing the password again. */
export const RECENT_PASSWORD_MS = 10 * 60 * 1000;
const ES256 = -7;
const RS256 = -257;

/** 422, not 401: a portal signs the person out on a 401. */
export class PasskeyStepError extends Error {
  constructor(readonly code: 'password_required' | 'wrong_password' | 'passkey_expired', message: string) {
    super(message);
  }
}

export class PasskeyExistsError extends Error {
  constructor() {
    super('This passkey is already on an account');
  }
}

export class PasskeyNotFoundError extends Error {
  constructor() {
    super('Passkey not found');
  }
}

export type PasskeyView = Pick<StoredPasskey, 'id' | 'name' | 'createdAt' | 'lastUsedAt'>;

/** Settings: an installer's passkeys. Each can confirm a sign-in after the password, as an authenticator code does. */
@Injectable()
export class PasskeyUseCases {
  private readonly logger = new Logger(PasskeyUseCases.name);

  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(PASSKEY_REPOSITORY) private readonly passkeys: PasskeyRepository,
    @Inject(TWO_FACTOR_REPOSITORY) private readonly enrolments: TwoFactorRepository,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async list(accessToken: string): Promise<PasskeyView[]> {
    return (await this.passkeys.listFor((await this.installer(accessToken)).userId)).map(toView);
  }

  async startAdding(accessToken: string, currentPassword?: string) {
    const installer = await this.installer(accessToken);
    const { userId } = installer;
    await this.assertPasswordKnown(userId, accessToken, currentPassword);
    const existing = await this.passkeys.listFor(userId);
    return {
      rp: { id: this.rp.id, name: 'FleetPro' },
      user: { id: userHandle(userId), name: installer.email, displayName: installer.fullName },
      challenge: await this.newChallenge(userId),
      pubKeyCredParams: [ES256, RS256].map((alg) => ({ type: 'public-key', alg })),
      timeout: CHALLENGE_TTL_MS,
      excludeCredentials: existing.map((p) => ({ type: 'public-key', id: p.credentialId })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      attestation: 'none',
    };
  }

  async finishAdding(accessToken: string, body: unknown, userAgent?: string): Promise<PasskeyView & { recoveryCodes: string[] }> {
    const installer = await this.installer(accessToken);
    const credential = readCredential(body);
    const challenge = answeredChallenge(credential, 'webauthn.create', this.rp);
    const ticket = await this.passkeys.takeTicket(challenge, 'add');
    if (ticket?.userId !== installer.userId) throw expired();

    const passkey: StoredPasskey = {
      ...readNewPasskey(credential, this.rp),
      id: randomUUID(),
      userId: installer.userId,
      name: deviceName(userAgent),
      createdAt: new Date(),
      lastUsedAt: null,
    };
    if (await this.passkeys.findByCredentialId(passkey.credentialId)) throw new PasskeyExistsError();
    // First, so a passkey is never on without them.
    const recoveryCodes = await this.giveRecoveryCodes(installer.userId);
    if (!(await this.passkeys.add(passkey))) throw new PasskeyExistsError();
    await this.tell(installer, passkey, 'added');
    return { ...toView(passkey), recoveryCodes };
  }

  async remove(accessToken: string, id: string): Promise<void> {
    const installer = await this.installer(accessToken);
    const removed = await this.passkeys.remove(installer.userId, id);
    if (!removed) throw new PasskeyNotFoundError();
    await this.dropUnusedRecoveryCodes(installer.userId);
    await this.tell(installer, removed, 'removed');
  }

  /** Lets the session a password just opened add a passkey for a few minutes. Best effort: the sign-in stands without it. */
  async rememberPasswordSignIn(userId: string, accessToken: string): Promise<void> {
    await orFallback(
      () => this.passkeys.saveTicket({ key: hashed(accessToken), purpose: 'password', userId, expiresAt: inMs(RECENT_PASSWORD_MS) }),
      undefined,
      (error) => this.logger.warn(`recent_password_not_saved:${errorMessage(error)}`),
    );
  }

  private get rp() {
    return relyingParty(this.config.app.installerAppUrl);
  }

  private installer(accessToken: string): Promise<StoredInstaller & { userId: string }> {
    return currentInstaller({ tokens: this.tokens, installers: this.installers }, accessToken) as Promise<StoredInstaller & { userId: string }>;
  }

  private async assertPasswordKnown(userId: string, accessToken: string, currentPassword?: string): Promise<void> {
    if (currentPassword === undefined) {
      if (await this.passkeys.hasTicket(hashed(accessToken), 'password', userId)) return;
      throw new PasskeyStepError('password_required', 'Enter your password to add a passkey');
    }
    const user = await this.users.findById(userId);
    if (!user || !(await this.hasher.verify(currentPassword, user.passwordHash))) {
      throw new PasskeyStepError('wrong_password', 'That password is not right');
    }
  }

  /** Codes for an account that has none in use: given with whichever comes first, a passkey or the authenticator. */
  private async giveRecoveryCodes(userId: string): Promise<string[]> {
    const [enrolment, passkeys] = await Promise.all([this.enrolments.findByUserId(userId), this.passkeys.listFor(userId)]);
    const inUse = passkeys.length > 0 || isTwoFactorActive(enrolment);
    if (inUse && enrolment?.recoveryCodeHashes.length) return [];

    const codes = mintRecoveryCodes();
    const recoveryCodeHashes = codes.map(hashRecoveryCode);
    if (!enrolment) {
      await this.enrolments.save(withoutAuthenticator(null, userId, recoveryCodeHashes));
      return codes;
    }
    const next = { ...enrolment, recoveryCodeHashes, version: enrolment.version + 1, updatedAt: new Date() };
    if (!(await this.enrolments.saveIfVersion(next, enrolment.version))) throw expired();
    return codes;
  }

  /** Losing the version race means the account just changed; codes left behind are replaced when either is turned on. */
  private async dropUnusedRecoveryCodes(userId: string): Promise<void> {
    const [enrolment, passkeys] = await Promise.all([this.enrolments.findByUserId(userId), this.passkeys.listFor(userId)]);
    if (!enrolment || passkeys.length > 0 || enrolment.confirmedAt) return;
    await this.enrolments.saveIfVersion(withoutAuthenticator(enrolment, userId, []), enrolment.version);
  }

  private async newChallenge(userId: string): Promise<string> {
    const key = randomBytes(32).toString('base64url');
    await this.passkeys.saveTicket({ key, purpose: 'add', userId, expiresAt: inMs(CHALLENGE_TTL_MS) });
    return key;
  }

  /** The change has already happened, so a failed email or audit row is only logged. */
  private async tell(installer: StoredInstaller & { userId: string }, passkey: StoredPasskey, change: 'added' | 'removed'): Promise<void> {
    const added = change === 'added';
    await Promise.all([
      orFallback(
        () => this.mailer.send({
          to: installer.email,
          kind: `passkey_${change}`,
          subject: added ? PASSKEY_ADDED_SUBJECT : PASSKEY_REMOVED_SUBJECT,
          template: added ? PASSKEY_ADDED_EMAIL_TEMPLATE : PASSKEY_REMOVED_EMAIL_TEMPLATE,
          variables: { passkeyName: passkey.name, year: String(new Date().getFullYear()) },
        }),
        undefined,
        (error) => this.logger.warn(`passkey_email_failed:${change}:${errorMessage(error)}`),
      ),
      orFallback(
        () => this.activity.record({
          tenantId: SYSTEM_TENANT_ID,
          service: 'auth',
          action: `installer.passkey.${change}`,
          entityType: 'user',
          entityId: installer.userId,
          summary: `Installer passkey ${change}`,
          actorId: installer.userId,
          actorRole: Role.INSTALLER,
          actorEmail: installer.email,
          metadata: { passkeyId: passkey.id, name: passkey.name },
        }),
        undefined,
        (error) => this.logger.warn(`activity_log_record_failed:installer.passkey.${change}:${errorMessage(error)}`),
      ),
    ]);
  }
}

const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/Edg(A|iOS)?\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/(Firefox|FxiOS)\//, 'Firefox'],
  [/(Chrome|CriOS)\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const DEVICES: ReadonlyArray<[RegExp, string]> = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Macintosh/, 'Mac'],
  [/CrOS/, 'Chromebook'],
  [/Linux/, 'Linux'],
];

/** "Chrome on Mac". Built only from the names above, so it is safe to show and email. */
export function deviceName(userAgent = ''): string {
  const named = (names: ReadonlyArray<[RegExp, string]>) => names.find(([pattern]) => pattern.test(userAgent))?.[1];
  return [named(BROWSERS), named(DEVICES)].filter(Boolean).join(' on ') || 'Passkey';
}

const toView = ({ id, name, createdAt, lastUsedAt }: StoredPasskey): PasskeyView => ({ id, name, createdAt, lastUsedAt });
const hashed = (token: string) => createHash('sha256').update(token).digest('hex');
const expired = () => new PasskeyStepError('passkey_expired', 'That took too long. Start again.');
const inMs = (ms: number) => new Date(Date.now() + ms);
