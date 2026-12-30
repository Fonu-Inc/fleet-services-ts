import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SecretCipherService, generateTotpSecret, matchTotpStep, totpEnrolmentUri } from '@shared/crypto';
import { AuthUser } from './contexts/auth/session/domain/entities/auth-user.entity';
import { USER_REPOSITORY } from './contexts/auth/session';
import {
  LoginUseCase,
  type LoginAudience,
  type LoginCommand,
} from './contexts/auth/session/application/use-cases/login.use-case';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import {
  checkPasskey,
  passkeyRequestOptions,
  type PasskeyRequestOptions,
} from './passkey-sign-in';
import { PASSKEY_REPOSITORY, type PasskeyRepository, type StoredPasskey } from './passkey.repository';
import { ENROLMENT_TTL_SECONDS, issueChallengeToken, readChallengeToken } from './two-factor-login';
import { checkCodeAttempt } from './two-factor-attempts';
import {
  TWO_FACTOR_REPOSITORY,
  isTwoFactorActive,
  withoutAuthenticator,
  type StoredTwoFactorEnrolment,
  type TwoFactorRepository,
} from './two-factor.repository';
import {
  InvalidTwoFactorCodeError,
  totpIssuer,
  consumeRecoveryCode,
  hashRecoveryCode,
  mintRecoveryCodes,
} from './two-factor.use-cases';
import { relyingParty } from './webauthn';

/** A challenge names its portal, so one portal's challenge cannot finish another's sign-in. */
const CHALLENGE_AUDIENCES: Record<LoginAudience, string> = {
  system: 'admin-login',
  tenant: 'tenant-login',
  installer: 'installer-login',
};

/** The installer app's challenges: no passkeys there, and the PIN follows instead of a session. */
const APP_CODE = 'installer-app-login';
const APP_ENROLMENT = 'installer-app-enrolment';

export class InvalidChallengeError extends Error {
  readonly code = 'sign_in_expired';

  constructor() {
    super('This sign-in has expired; start again');
  }
}

/** A wrong code against a genuine challenge, carrying whose sign-in it was for the audit trail. */
export class LoginCodeRefusedError extends InvalidTwoFactorCodeError {
  constructor(readonly user: AuthUser) {
    super();
  }
}

export type Session = Awaited<ReturnType<LoginUseCase['issueSession']>>;
export type SecondFactor = 'authenticator' | 'pin' | 'recovery_code' | 'enrolment' | 'passkey';

/** The installer app's own second step: enter the PIN, or choose one the first time. */
export type PinChallenge = { kind: 'pin'; step: 'pin' | 'set_pin'; challengeToken: string; recoveryCodes?: string[] };

export type SecondStepMethod = 'passkey' | 'authenticator' | 'recovery_code';

export type LoginStart =
  | { kind: 'session'; session: Session }
  | { kind: 'code'; challengeToken: string; methods?: SecondStepMethod[]; passkey?: PasskeyRequestOptions }
  | PinChallenge
  | { kind: 'enrolment'; challengeToken: string; secret: string; otpauthUri: string; optional?: true };

type AcceptedCode = { changes: Partial<StoredTwoFactorEnrolment>; secondFactor: SecondFactor };
export type VerifiedLogin = { user: AuthUser; secondFactor: SecondFactor; recoveryCodes?: string[]; app?: boolean };
type OpenChallenge = { user: AuthUser; enrolment: StoredTwoFactorEnrolment; passkeys: StoredPasskey[]; label: string };
export type CompletedLogin = { session: Session & { recoveryCodes?: string[] }; secondFactor: SecondFactor };

/**
 * Sign-in with a second factor, for every portal. Someone who turned
 * two-factor on gets a short-lived challenge from the password, never a
 * session. On the admin portal the platform can also require it: an admin who
 * never set up an authenticator is enrolled in the same step, so the
 * requirement itself locks nobody out. On the installer portal a passkey can
 * answer the challenge too, and the installer app offers enrolment to whoever
 * has neither.
 */
@Injectable()
export class TwoFactorLogin {
  constructor(
    @Inject(LoginUseCase) private readonly login: LoginUseCase,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(TWO_FACTOR_REPOSITORY) private readonly enrolments: TwoFactorRepository,
    @Inject(SecretCipherService) private readonly cipher: SecretCipherService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(PASSKEY_REPOSITORY) private readonly passkeys: PasskeyRepository,
  ) {}

  async start(audience: LoginAudience, command: LoginCommand): Promise<LoginStart> {
    return this.begin(audience, await this.login.verifyForAudience(command, audience));
  }

  /** For a user whose password and portal were already checked. */
  async begin(audience: LoginAudience, user: AuthUser): Promise<LoginStart> {
    return (await this.codeOwed(audience, user)) ?? { kind: 'session', session: await this.login.issueSession(user) };
  }

  /** Null when this sign-in needs no code. */
  async codeOwed(audience: LoginAudience, user: AuthUser): Promise<LoginStart | null> {
    const [enrolment, passkeys] = await this.secondSteps(audience, user.id);
    if (passkeys.length > 0) {
      const row = enrolment ?? (await this.missingRow(user.id));
      const challengeToken = this.challengeFor(audience, row);
      const passkey = passkeyRequestOptions(challengeToken, passkeys, this.rp);
      return { kind: 'code', challengeToken, methods: ['passkey', ...codeMethods(row)], passkey };
    }
    if (isTwoFactorActive(enrolment)) {
      const challengeToken = this.challengeFor(audience, enrolment);
      return { kind: 'code', challengeToken, ...(audience === 'installer' && { methods: codeMethods(enrolment) }) };
    }
    if (audience === 'system' && this.config.adminTwoFactorRequired) return this.enrolAtSignIn(user, enrolment);
    return null;
  }

  /** The installer app after the password: the code, or an offer to set one up that can be skipped. */
  async beginApp(user: AuthUser): Promise<LoginStart> {
    const [enrolment, passkeys] = await this.secondSteps('installer', user.id);
    if (passkeys.length === 0 && !isTwoFactorActive(enrolment)) return this.enrolAtSignIn(user, enrolment, APP_ENROLMENT);
    const row = enrolment ?? (await this.missingRow(user.id));
    return { kind: 'code', challengeToken: this.sign(APP_CODE, row), methods: codeMethods(row) };
  }

  /** Turns down the app's offer. Only an offer: a code that is owed cannot be skipped. */
  async skipEnrolment(challengeToken: string): Promise<AuthUser> {
    return (await this.open('installer', challengeToken, [APP_ENROLMENT])).user;
  }

  async complete(audience: LoginAudience, challengeToken: string, code: string): Promise<CompletedLogin> {
    const { user, secondFactor, recoveryCodes } = await this.verify(audience, challengeToken, code);
    const session = await this.login.issueSession(user);
    return { session: recoveryCodes ? { ...session, recoveryCodes } : session, secondFactor };
  }

  /** Checks the challenge and the code, and spends the challenge. Opens no session. */
  async verify(audience: LoginAudience, challengeToken: string, code: string): Promise<VerifiedLogin> {
    const labels = [CHALLENGE_AUDIENCES[audience], ...(audience === 'installer' ? [APP_CODE, APP_ENROLMENT] : [])];
    const { user, enrolment, label } = await this.open(audience, challengeToken, labels);
    const enrolling = label === APP_ENROLMENT || (audience === 'system' && enrolment.confirmedAt === null);
    const verified = enrolling ? await this.confirmAtSignIn(user, enrolment, code) : await this.checkCode(user, enrolment, code);
    return label === CHALLENGE_AUDIENCES[audience] ? verified : { ...verified, app: true };
  }

  /** As verify, with a passkey in place of the code. The app's challenges are refused: it has no passkeys. */
  async verifyPasskey(challengeToken: string, credential: unknown): Promise<VerifiedLogin> {
    const { user, enrolment, passkeys } = await this.open('installer', challengeToken, [CHALLENGE_AUDIENCES.installer]);
    await checkPasskey(this.passkeys, { user, passkeys, challengeToken, credential, rp: this.rp });
    return this.spend(user, enrolment, {}, 'passkey');
  }

  /** What a challenge stands for now. One that no longer fits the account has expired. */
  private async open(audience: LoginAudience, challengeToken: string, labels: string[]): Promise<OpenChallenge> {
    const challenge = readChallengeToken(challengeToken, this.config.auth.jwtSecret);
    if (!challenge || !labels.includes(challenge.audience)) throw new InvalidChallengeError();

    const user = await this.admit(audience, challenge.userId);
    const [enrolment, passkeys] = await this.secondSteps(audience, user.id);
    if (!enrolment || enrolment.version !== challenge.version) throw new InvalidChallengeError();
    const protectedNow = isTwoFactorActive(enrolment) || passkeys.length > 0;
    if (audience !== 'system' && protectedNow === (challenge.audience === APP_ENROLMENT)) throw new InvalidChallengeError();
    return { user, enrolment, passkeys, label: challenge.audience };
  }

  /** Only installers have passkeys. */
  private secondSteps(audience: LoginAudience, userId: string): Promise<[StoredTwoFactorEnrolment | null, StoredPasskey[]]> {
    return Promise.all([this.enrolments.findByUserId(userId), audience === 'installer' ? this.passkeys.listFor(userId) : []]);
  }

  /** Two changes at once can leave a passkey without its row; a sign-in needs the row's version. */
  private async missingRow(userId: string): Promise<StoredTwoFactorEnrolment> {
    const row = withoutAuthenticator(null, userId, []);
    await this.enrolments.save(row);
    return row;
  }

  private get rp() {
    return relyingParty(this.config.app.installerAppUrl);
  }

  /** The account as it is now: disabled, unverified or moved off this portal since the password step ends it. */
  async admit(audience: LoginAudience, userId: string): Promise<AuthUser> {
    const stored = await this.users.findById(userId);
    if (!stored || stored.accountStatus === 'disabled' || stored.emailVerificationToken) throw new InvalidChallengeError();
    const user = AuthUser.create({ id: stored.id, email: stored.email, role: stored.role, tenantId: stored.tenantId });
    if (!this.login.admits(user, audience)) throw new InvalidChallengeError();
    return user;
  }

  private async checkCode(user: AuthUser, enrolment: StoredTwoFactorEnrolment, code: string): Promise<VerifiedLogin> {
    const accepted = await checkCodeAttempt(this.enrolments, user.id, () => this.acceptCode(enrolment, code));
    if (!accepted) throw new LoginCodeRefusedError(user);
    return this.spend(user, enrolment, accepted.changes, accepted.secondFactor);
  }

  private acceptCode(enrolment: StoredTwoFactorEnrolment, code: string): AcceptedCode | null {
    const step = isTwoFactorActive(enrolment) ? matchTotpStep(this.cipher.decrypt(enrolment.secretCiphertext), code) : null;
    if (step !== null && step > (enrolment.lastUsedStep ?? -1)) {
      return { changes: { lastUsedStep: step }, secondFactor: 'authenticator' };
    }
    const remaining = consumeRecoveryCode(code, enrolment.recoveryCodeHashes);
    return remaining ? { changes: { recoveryCodeHashes: remaining }, secondFactor: 'recovery_code' } : null;
  }

  private async confirmAtSignIn(user: AuthUser, enrolment: StoredTwoFactorEnrolment, code: string): Promise<VerifiedLogin> {
    const secret = this.cipher.decrypt(enrolment.secretCiphertext);
    const step = await checkCodeAttempt(this.enrolments, user.id, () => matchTotpStep(secret, code));
    if (step === null) throw new LoginCodeRefusedError(user);
    const recoveryCodes = mintRecoveryCodes();
    const changes = { confirmedAt: new Date(), recoveryCodeHashes: recoveryCodes.map(hashRecoveryCode), lastUsedStep: step };
    return { ...(await this.spend(user, enrolment, changes, 'enrolment')), recoveryCodes };
  }

  /** Moves the version on, atomically: of two uses of one challenge, only the first gets through. */
  private async spend(
    user: AuthUser,
    enrolment: StoredTwoFactorEnrolment,
    changes: Partial<StoredTwoFactorEnrolment>,
    secondFactor: SecondFactor,
  ): Promise<VerifiedLogin> {
    const next = { ...enrolment, ...changes, version: enrolment.version + 1, updatedAt: new Date() };
    if (!(await this.enrolments.saveIfVersion(next, enrolment.version))) throw new InvalidChallengeError();
    return { user, secondFactor };
  }

  /** Saved unconfirmed, so an offer nobody takes up turns nothing on. */
  private async enrolAtSignIn(user: AuthUser, existing: StoredTwoFactorEnrolment | null, offer?: typeof APP_ENROLMENT): Promise<LoginStart> {
    const secret = generateTotpSecret();
    const now = new Date();
    const enrolment: StoredTwoFactorEnrolment = {
      userId: user.id,
      secretCiphertext: this.cipher.encrypt(secret).ciphertext,
      confirmedAt: null,
      recoveryCodeHashes: [],
      lastUsedStep: null,
      version: (existing?.version ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.enrolments.save(enrolment);
    return {
      kind: 'enrolment',
      challengeToken: offer ? this.sign(offer, enrolment, ENROLMENT_TTL_SECONDS) : this.challengeFor('system', enrolment),
      secret,
      otpauthUri: totpEnrolmentUri({ secret, accountName: user.email, issuer: totpIssuer(user.role) }),
      ...(offer && { optional: true as const }),
    };
  }

  private challengeFor(audience: LoginAudience, enrolment: StoredTwoFactorEnrolment): string {
    return this.sign(CHALLENGE_AUDIENCES[audience], enrolment);
  }

  private sign(label: string, { userId, version }: StoredTwoFactorEnrolment, ttlSeconds?: number): string {
    return issueChallengeToken({ userId, audience: label, version }, this.config.auth.jwtSecret, Date.now(), ttlSeconds);
  }
}

function codeMethods(enrolment: StoredTwoFactorEnrolment): SecondStepMethod[] {
  return [
    ...(isTwoFactorActive(enrolment) ? ['authenticator' as const] : []),
    ...(enrolment.recoveryCodeHashes.length > 0 ? ['recovery_code' as const] : []),
  ];
}

export type PendingLogin = Exclude<LoginStart, { kind: 'session' }>;

/** What a login answers while a code is still owed. */
export function challengeBody(started: PendingLogin) {
  if (started.kind === 'pin') {
    const { step, challengeToken, recoveryCodes } = started;
    return { pinRequired: true, step, challengeToken, ...(recoveryCodes && { recoveryCodes }) };
  }
  if (started.kind === 'code') {
    const { challengeToken, methods, passkey } = started;
    return { twoFactorRequired: true, step: 'code', challengeToken, ...(methods && { methods }), ...(passkey && { passkey }) };
  }
  return {
    twoFactorRequired: true,
    step: 'enrolment',
    ...(started.optional && { optional: true }),
    challengeToken: started.challengeToken,
    enrolment: { secret: started.secret, otpauthUri: started.otpauthUri },
  };
}
