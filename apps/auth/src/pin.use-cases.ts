import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { AppConfigService } from '@shared/config';
import { MailerService } from '@shared/mailer';
import { PASSWORD_HASHER, RefreshUseCase, SESSION_STORE, TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import { InvalidRefreshTokenError } from './contexts/auth/session/domain/errors/invalid-refresh-token.error';
import { resolveActorUser } from './contexts/auth/session/application/use-cases/support/resolve-actor-user';
import type { PasswordHasher } from './contexts/auth/session/domain/ports/password-hasher.port';
import type { SessionStore } from './contexts/auth/session/domain/ports/session-store.port';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { PIN_REPOSITORY, type PinRepository } from './pin.repository';
import { RESET_PIN_EMAIL_TEMPLATE, RESET_PIN_SUBJECT } from './templates/reset-pin.template';

export const PIN_ATTEMPT_LIMIT = 5;
export const PIN_RESET_TTL_MS = 30 * 60 * 1000;

export class PinNotSetError extends Error {
  constructor() {
    super('No PIN is set for this account');
  }
}

export class WrongPinError extends Error {
  constructor(readonly attemptsLeft: number) {
    super(attemptsLeft > 0 ? 'Incorrect PIN' : 'Too many incorrect PINs. Sign in with your password.');
  }
}

export class InvalidPinResetTokenError extends Error {
  constructor() {
    super('This reset link is invalid or has expired');
  }
}

@Injectable()
export class PinUseCases {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(PIN_REPOSITORY) private readonly pins: PinRepository,
    @Inject(MailerService) private readonly mailer: MailerService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(RefreshUseCase) private readonly refresh: RefreshUseCase,
  ) {}

  async set(accessToken: string, pin: string) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);
    await this.pins.save(actor.id, await this.hasher.hash(pin));
  }

  async remove(accessToken: string) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);
    await this.pins.remove(actor.id);
  }

  /** Five wrong PINs in a row end the session; the next one starts from a password sign in. */
  async verify(accessToken: string, pin: string, refreshToken?: string) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);
    await this.check(actor.id, pin, refreshToken);
    return actor;
  }

  /** Reopens a saved session with the PIN alone: new tokens, as a refresh gives, so it counts as activity. */
  async unlock(refreshToken: string, pin: string) {
    const owner = (await this.sessions.getByRefreshToken(refreshToken)) ?? (await this.sessions.findSpent(refreshToken))?.user;
    if (!owner) throw new InvalidRefreshTokenError();
    // A session past its idle limit is over: no PIN attempt is spent on it.
    await this.refresh.assertNotIdleTooLong(refreshToken, owner.tenantId);
    await this.check(owner.id, pin, refreshToken);
    return this.refresh.execute(refreshToken);
  }

  private async check(userId: string, pin: string, refreshToken?: string) {
    const hash = await this.pins.findHash(userId);
    if (!hash) throw new PinNotSetError();
    if (await this.hasher.verify(pin, hash)) {
      await this.pins.clearFailures(userId);
      return;
    }

    const failures = await this.pins.recordFailure(userId);
    if (failures < PIN_ATTEMPT_LIMIT) throw new WrongPinError(PIN_ATTEMPT_LIMIT - failures);

    await this.pins.clearFailures(userId);
    const session = refreshToken ? await this.sessions.getByRefreshToken(refreshToken) : null;
    if (session?.id === userId) await this.sessions.revokeFamily(refreshToken!);
    else await this.sessions.deleteAllForUser(userId);
    throw new WrongPinError(0);
  }

  // Same answer whether or not the account exists, so this cannot enumerate accounts.
  async forgot(email: string, portal: 'tenant' | 'installer' = 'tenant') {
    const user = await this.users.findByEmail(email, portal);
    if (!user || user.accountStatus === 'disabled' || !(await this.pins.findHash(user.id))) return null;

    const token = randomBytes(32).toString('base64url');
    await this.pins.saveResetToken(user.id, hashToken(token), new Date(Date.now() + PIN_RESET_TTL_MS));
    const link = new URL(portal === 'installer' ? this.config.app.installerPinResetLink : this.config.app.pinResetLink);
    link.searchParams.set('token', token);
    await this.mailer.send({
      to: user.email,
      kind: 'pin_reset',
      subject: RESET_PIN_SUBJECT,
      template: RESET_PIN_EMAIL_TEMPLATE,
      variables: { resetLink: link.toString(), year: String(new Date().getFullYear()) },
    });
    return user;
  }

  async reset(token: string, pin: string) {
    const claim = await this.pins.claimResetToken(hashToken(token), new Date());
    if (!claim) throw new InvalidPinResetTokenError();
    await this.pins.save(claim.userId, await this.hasher.hash(pin));
    return claim.userId;
  }

  async hasPin(userId: string) {
    return (await this.pins.findHash(userId)) !== null;
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
