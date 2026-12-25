import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { PASSWORD_HASHER } from './contexts/auth/session';
import type { AuthUser } from './contexts/auth/session/domain/entities/auth-user.entity';
import type { PasswordHasher } from './contexts/auth/session/domain/ports/password-hasher.port';
import { PIN_REPOSITORY, type PinRepository } from './pin.repository';
import { PIN_ATTEMPT_LIMIT, WrongPinError } from './pin.use-cases';
import { issueChallengeToken, readChallengeToken } from './two-factor-login';
import { InvalidChallengeError, TwoFactorLogin, type PinChallenge } from './two-factor-login.use-case';

const STEP_AUDIENCES = { pin: 'installer-login-pin', set_pin: 'installer-login-set-pin' } as const;

export type PinStep = { user: AuthUser; step: PinChallenge['step']; version: number };

/** The installer app's second sign-in step: the PIN, or choosing one the first time. The session opens only after it. */
@Injectable()
export class PinLogin {
  constructor(
    @Inject(PIN_REPOSITORY) private readonly pins: PinRepository,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(TwoFactorLogin) private readonly twoFactor: TwoFactorLogin,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  /** Only once the second factor is settled: whoever holds this challenge needs nothing but the PIN. */
  async begin(user: AuthUser, ttlSeconds?: number): Promise<PinChallenge> {
    const stored = await this.pins.findForLogin(user.id);
    const step = stored ? 'pin' : 'set_pin';
    const challenge = { userId: user.id, audience: STEP_AUDIENCES[step], version: stored?.version ?? 0 };
    return { kind: 'pin', step, challengeToken: issueChallengeToken(challenge, this.config.auth.jwtSecret, Date.now(), ttlSeconds) };
  }

  async read(challengeToken: string): Promise<PinStep> {
    const challenge = readChallengeToken(challengeToken, this.config.auth.jwtSecret);
    const step = (['pin', 'set_pin'] as const).find((s) => STEP_AUDIENCES[s] === challenge?.audience);
    if (!challenge || !step) throw new InvalidChallengeError();
    return { user: await this.twoFactor.admit('installer', challenge.userId), step, version: challenge.version };
  }

  /** Works once: a right PIN, or the fifth wrong one, spends the challenge and the next sign-in starts from the password. */
  async finish({ user, step, version }: PinStep, pin: string): Promise<void> {
    if (step === 'set_pin') {
      if (!(await this.pins.create(user.id, await this.hasher.hash(pin)))) throw new InvalidChallengeError();
      return;
    }
    // Counted before the check, so guesses sent at once cannot get more than five looks.
    const attempt = await this.pins.countLoginAttempt(user.id, version);
    const hash = await this.pins.findHash(user.id);
    if (attempt === null || !hash) throw new InvalidChallengeError();
    if (attempt <= PIN_ATTEMPT_LIMIT && (await this.hasher.verify(pin, hash))) {
      if (!(await this.pins.spendLogin(user.id, version))) throw new InvalidChallengeError();
      return;
    }
    if (attempt < PIN_ATTEMPT_LIMIT) throw new WrongPinError(PIN_ATTEMPT_LIMIT - attempt);
    await this.pins.spendLogin(user.id, version);
    throw new WrongPinError(0);
  }
}
