import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { errorMessage, on, orFallback, rethrowAs, type ErrorRule } from '@shared/errors';
import { ActivityLogService } from './activity-log.service';
import {
  AccountTypeDisabledError,
  EmailNotVerifiedError,
  ForbiddenError,
  InvalidAccessTokenError,
  InvalidCredentialsError,
  InvalidRefreshTokenError,
  MaintenanceModeError,
  UserNotFoundError,
} from './contexts/auth/session';
import { SessionExpiredError } from './contexts/auth/session/domain/errors/session-expired.error';
import { PasskeyRefusedError } from './passkey-sign-in';
import { InvalidChallengeError } from './two-factor-login.use-case';
import { InvalidTwoFactorCodeError } from './two-factor.use-cases';
import { TwoFactorCooldownError } from './two-factor-attempts';

export const invalidTokenRule = on(InvalidAccessTokenError, (e) => new UnauthorizedException(e.message));

export const accessTokenRules: readonly ErrorRule[] = [
  invalidTokenRule,
  on(ForbiddenError, (e) => new ForbiddenException(e.message)),
];

export const actorRules: readonly ErrorRule[] = [
  on(UserNotFoundError, (e) => new UnauthorizedException(e.message)),
  ...accessTokenRules,
];

export const codeCooldownRule = on(
  TwoFactorCooldownError,
  (e) => new HttpException({ message: e.message, retryAfterSeconds: e.retryAfterSeconds }, HttpStatus.TOO_MANY_REQUESTS),
);

/** The code tells the client to start over, where a wrong code can be tried again. */
export const expiredSignInRule = on(InvalidChallengeError, (e) => new UnauthorizedException({ message: e.message, code: e.code }));

// A timed-out session carries a code so the client can say "signed out for inactivity".
export const authRules: readonly ErrorRule[] = [
  codeCooldownRule,
  on(MaintenanceModeError, (e) => new ServiceUnavailableException({ message: e.message, code: e.code })),
  on(AccountTypeDisabledError, (e) => new ForbiddenException({ message: e.message, code: e.code })),
  on(InvalidRefreshTokenError, (e) => new UnauthorizedException({ message: e.message, code: e.code })),
  on(SessionExpiredError, (e) => new UnauthorizedException({ message: e.message, code: e.code })),
  on(InvalidCredentialsError, (e) => new UnauthorizedException(e.message)),
  expiredSignInRule,
  on(PasskeyRefusedError, (e) => new UnauthorizedException(e.message)),
  on(InvalidTwoFactorCodeError, (e) => new UnauthorizedException(e.message)),
  on(EmailNotVerifiedError, (e) => new ForbiddenException(e.message)),
  on(ForbiddenError, (e) => new ForbiddenException(e.message)),
];

export function rethrowActorError(error: unknown): void {
  const rule = actorRules.find(({ type }) => error instanceof type);
  if (rule) throw rule.map(error as Error);
}

export abstract class BaseAuthController {
  protected readonly logger = new Logger(this.constructor.name);

  constructor(protected readonly activityLogService: ActivityLogService) {}

  protected runAuthUseCase<T>(fn: () => Promise<T>): Promise<T> {
    return rethrowAs(fn, authRules);
  }

  protected withAccessToken<T>(fn: () => Promise<T>): Promise<T> {
    return rethrowAs(fn, accessTokenRules);
  }

  protected rethrowCodeCooldown(error: unknown): void {
    if (error instanceof TwoFactorCooldownError) throw codeCooldownRule.map(error);
  }

  protected rethrowInvalidAccessToken(error: unknown): void {
    if (error instanceof InvalidAccessTokenError) throw new UnauthorizedException(error.message);
  }

  protected requireAccessToken(header?: string): string {
    const token = this.extractBearerToken(header);
    if (!token) throw new UnauthorizedException('Missing authorization');
    return token;
  }

  protected extractBearerToken(header?: string): string | null {
    if (!header) return null;
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
    return token;
  }

  protected parseNumericQuery(value?: string): number | undefined {
    if (value == null || value.trim() === '') return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  protected async tryRecordActivity(command: Parameters<ActivityLogService['record']>[0]): Promise<boolean> {
    return orFallback(
      async () => {
        await this.activityLogService.record(command);
        return true;
      },
      false,
      (error) => this.logger.warn(`activity_log_record_failed:${command.action}:${errorMessage(error)}`),
    );
  }

  protected async tryRecordActivityFromAccessToken(
    accessToken: string,
    command: Parameters<ActivityLogService['recordFromAccessToken']>[1],
  ): Promise<boolean> {
    return orFallback(
      async () => {
        await this.activityLogService.recordFromAccessToken(accessToken, command);
        return true;
      },
      false,
      (error) => this.logger.warn(`activity_log_record_failed:${command.action}:${errorMessage(error)}`),
    );
  }
}
