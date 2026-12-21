import { Inject, Injectable, Logger } from "@nestjs/common";
import { holdsMisplacedSystemRole, isPlatformActor } from "@shared/identity";
import { AuthUser } from "../../domain/entities/auth-user.entity";
import { EmailNotVerifiedError } from "../../domain/errors/email-not-verified.error";
import { ForbiddenError } from "../../domain/errors/forbidden.error";
import { InvalidRefreshTokenError } from "../../domain/errors/invalid-refresh-token.error";
import { MaintenanceModeError } from "../../domain/errors/maintenance-mode.error";
import { AccountTypeDisabledError } from "../../domain/errors/account-type-disabled.error";
import { SessionExpiredError } from "../../domain/errors/session-expired.error";
import {
  SESSION_POLICY_READER,
  type SessionPolicyReader,
} from "../../domain/ports/session-policy.port";
import {
  SESSION_STORE,
  type SessionStore,
} from "../../domain/ports/session-store.port";
import {
  TOKEN_SERVICE,
  type TokenService,
} from "../../domain/ports/token-service.port";
import {
  USER_REPOSITORY,
  type UserRepository,
} from "../../domain/ports/user-repository.port";

export const REUSE_GRACE_MS = 10_000;

@Injectable()
export class RefreshUseCase {
  private readonly logger = new Logger(RefreshUseCase.name);

  constructor(
    @Inject(SESSION_STORE)
    private readonly sessionStore: SessionStore,
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepo: UserRepository,
    @Inject(SESSION_POLICY_READER)
    private readonly policy: SessionPolicyReader,
  ) {}

  async execute(refreshToken: string) {
    const live = await this.sessionStore.getByRefreshToken(refreshToken);
    const user = live ?? (await this.spentWithinGrace(refreshToken));
    if (!user) throw new InvalidRefreshTokenError();

    await this.assertNotIdleTooLong(refreshToken, user.tenantId);

    const storedUser = await this.userRepo.findById(user.id);
    if (!storedUser) {
      await this.sessionStore.deleteByRefreshToken(refreshToken);
      throw new InvalidRefreshTokenError();
    }
    if (storedUser.accountStatus === "disabled") {
      await this.sessionStore.deleteByRefreshToken(refreshToken);
      throw new ForbiddenError("This account has been disabled");
    }
    // Registration issues a session before verification; without this it renews forever unverified.
    if (storedUser.emailVerificationToken) {
      await this.sessionStore.deleteByRefreshToken(refreshToken);
      throw new EmailNotVerifiedError();
    }
    // Login refuses these accounts; a session opened before that change must not keep renewing.
    if (holdsMisplacedSystemRole(storedUser)) {
      await this.sessionStore.deleteByRefreshToken(refreshToken);
      throw new ForbiddenError("This session can no longer be renewed");
    }

    // The account as it is now, so a role or tenant change reaches the next token.
    const current = AuthUser.create({
      id: storedUser.id,
      email: storedUser.email,
      role: storedUser.role,
      tenantId: storedUser.tenantId,
    });
    // Refused, not destroyed: the session resumes once maintenance ends.
    if (!isPlatformActor(current) && (await this.policy.maintenanceMode())) {
      throw new MaintenanceModeError();
    }
    if (!isPlatformActor(current) && this.policy.accountTypeOpen && !(await this.policy.accountTypeOpen(current.tenantId))) {
      await this.sessionStore.deleteByRefreshToken(refreshToken);
      throw new AccountTypeDisabledError();
    }

    // Rotated on every use, so a leaked token has a single-use window.
    const newRefreshToken = this.tokenService.issueRefreshToken(current);
    const continued =
      (live && (await this.sessionStore.rotate(refreshToken, newRefreshToken, current))) ||
      // Spent by a concurrent refresh (another tab, a retried request) moments ago.
      ((await this.spentWithinGrace(refreshToken)) && (await this.sessionStore.branch(refreshToken, newRefreshToken, current)));
    if (!continued) throw new InvalidRefreshTokenError();

    return {
      accessToken: this.tokenService.issueAccessToken(current),
      refreshToken: newRefreshToken,
      expiresIn: 3600,
    };
  }

  /** Within the grace window racing tabs stay signed in; after it a replay ends the whole session. */
  private async spentWithinGrace(refreshToken: string): Promise<AuthUser | null> {
    const spent = await this.sessionStore.findSpent(refreshToken);
    if (!spent) return null;
    if (Date.now() - spent.spentAt.getTime() <= REUSE_GRACE_MS) return spent.user;
    await this.sessionStore.revokeFamily(refreshToken);
    this.logger.warn('refresh_token_reused: session revoked');
    throw new InvalidRefreshTokenError("refresh_reused");
  }

  /** Measured from the previous refresh; a timed-out session is destroyed so its token cannot be retried. */
  async assertNotIdleTooLong(refreshToken: string, tenantId: string): Promise<void> {
    const timeoutMinutes =
      this.policy.mobileIdleTimeoutMinutes && (await this.sessionStore.isMobile(refreshToken))
        ? await this.policy.mobileIdleTimeoutMinutes()
        : await this.policy.idleTimeoutMinutes(tenantId);
    if (timeoutMinutes === null) return;

    const lastActiveAt = await this.sessionStore.lastActiveAt(refreshToken);
    if (!lastActiveAt) return;

    const idleMinutes = Math.floor((Date.now() - lastActiveAt.getTime()) / 60_000);
    if (idleMinutes < timeoutMinutes) return;

    await this.sessionStore.deleteByRefreshToken(refreshToken);
    throw new SessionExpiredError(idleMinutes);
  }
}
