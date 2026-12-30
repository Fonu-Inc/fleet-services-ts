import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { NotificationSendClient } from './contexts/onboarding';
import {
  generateVerificationCode,
  hashApplicationToken,
  verificationCodeMatches,
} from './contexts/onboarding/domain/onboarding-application.support';
import { validateNigerianPhone } from './contexts/onboarding/domain/onboarding-application.validation';
import { Role, normalizeRole } from '@shared/rbac';
import { USER_REPOSITORY } from './contexts/auth/session';
import { LoginUseCase } from './contexts/auth/session/application/use-cases/login.use-case';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { PhoneSignInRepository } from './phone-sign-in.repository';
import { InvalidChallengeError, admitAgain, type Session } from './sign-in-challenge';

const CODE_TTL_MS = 10 * 60 * 1000;
const SEND_COOLDOWN_SECONDS = 60;
const MAX_SENDS_PER_HOUR = 5;
const MAX_SENDS_PER_DAY = 10;
const MAX_ATTEMPTS = 5;

/**
 * MTN Nigeria's number blocks (NCC numbering plan, with Visafone's 0704/07025/07026). A ported number keeps its
 * old block, so this says where the number started, not where it is now.
 */
export const MTN_PREFIXES = ['0703', '0704', '0706', '0707', '07025', '07026', '0803', '0806', '0810', '0813', '0814', '0816', '0903', '0906', '0913', '0916'];

export class PhoneNumberRefusedError extends Error {
  readonly field = 'phone';
}

export class PhoneCodeCooldownError extends Error {
  constructor(readonly retryAfterSeconds: number, message = `Wait ${retryAfterSeconds} seconds before requesting another code`) {
    super(message);
  }
}

export class InvalidPhoneCodeError extends Error {
  constructor(message = 'The code is incorrect or has expired') {
    super(message);
  }
}

/** +234 form of an MTN Nigeria number, or a refusal that says what is wrong. */
export function mtnSignInPhone(value: unknown): string {
  let phone: string;
  try {
    phone = validateNigerianPhone(value, 'phone');
  } catch (error) {
    throw new PhoneNumberRefusedError(error instanceof Error ? error.message : 'Enter a valid Nigerian mobile number');
  }
  const local = `0${phone.slice(4)}`;
  if (!MTN_PREFIXES.some((prefix) => local.startsWith(prefix))) throw new PhoneNumberRefusedError('Use an MTN number');
  return phone;
}

/** Owner operators sign in with their MTN number and an SMS code, no password. */
@Injectable()
export class PhoneSignIn {
  private readonly logger = new Logger(PhoneSignIn.name);

  constructor(
    @Inject(PhoneSignInRepository) private readonly repo: PhoneSignInRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(LoginUseCase) private readonly login: LoginUseCase,
    @Inject(NotificationSendClient) private readonly notifications: NotificationSendClient,
  ) {}

  /** Answers the same whether or not the number has an account, so the route cannot be used to find customers. */
  async sendCode(value: unknown): Promise<{ expiresInSeconds: number }> {
    const phone = mtnSignInPhone(value);
    const history = await this.repo.sendHistory(phone);
    if (history.secondsSinceLast !== null && history.secondsSinceLast < SEND_COOLDOWN_SECONDS) {
      throw new PhoneCodeCooldownError(SEND_COOLDOWN_SECONDS - history.secondsSinceLast);
    }
    if (history.lastHour >= MAX_SENDS_PER_HOUR || history.lastDay >= MAX_SENDS_PER_DAY) {
      throw new PhoneCodeCooldownError(3600, 'Too many codes requested for this number, try again later');
    }
    const userId = await this.repo.ownerOperatorId(phone);
    const code = generateVerificationCode();
    const id = randomUUID();
    await this.repo.saveCode({ id, phone, userId, codeHash: hashApplicationToken(code), expiresAt: new Date(Date.now() + CODE_TTL_MS) });
    if (userId) {
      await this.notifications.send({
        channel: 'sms',
        to: phone,
        body: `${code} is your FleetPro sign-in code. It expires in ${CODE_TTL_MS / 60_000} minutes. Never share it.`,
        contentType: 'text',
        notificationType: 'phone_sign_in_code',
        otp: code,
        dedupeKey: id,
        usage: { subjectType: 'user', subjectId: userId },
      }).catch((error: unknown) => {
        this.logger.error(`phone_sign_in_sms_failed:${error instanceof Error ? error.message : String(error)}`);
        throw new PhoneNumberRefusedError('Could not send the code, try again shortly');
      });
    }
    return { expiresInSeconds: CODE_TTL_MS / 1000 };
  }

  async verifyCode(value: unknown, code: unknown): Promise<Session> {
    const phone = mtnSignInPhone(value);
    const typed = String(code ?? '').replace(/\s/g, '');
    if (!/^\d{6}$/.test(typed)) throw new InvalidPhoneCodeError();
    const stored = await this.repo.takeAttempt(phone, MAX_ATTEMPTS);
    if (!stored) throw new InvalidPhoneCodeError('The code is incorrect or has expired, request a new one');
    if (!stored.userId || !verificationCodeMatches(typed, stored.codeHash)) {
      throw new InvalidPhoneCodeError(stored.attempts >= MAX_ATTEMPTS ? 'Too many incorrect attempts, request a new code' : undefined);
    }
    if (!(await this.repo.useCode(stored.id))) throw new InvalidPhoneCodeError();

    const user = await admitAgain(this.users, this.login, 'tenant', stored.userId);
    if (normalizeRole(user.role) !== Role.OWNER_OPERATOR) throw new InvalidChallengeError();
    return this.login.issueSession(user);
  }
}
