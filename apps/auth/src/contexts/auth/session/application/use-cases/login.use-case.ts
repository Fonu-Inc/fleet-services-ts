import type { AccountScope } from '@shared/access';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { PIN_REPOSITORY, type PinRepository } from '../../../../../pin.repository';
import { TenantOrganizationTypeReader } from '../../../../../tenant-organization-type.reader';
import { AuthUser } from '../../domain/entities/auth-user.entity';
import {
  IDENTITY_PROVIDER,
  type IdentityProvider,
} from '../../domain/ports/identity-provider.port';
import {
  SESSION_STORE,
  type SessionStore,
} from '../../domain/ports/session-store.port';
import {
  TOKEN_SERVICE,
  type TokenService,
} from '../../domain/ports/token-service.port';
import { Role, isBackOfficeRole, isSystemRole } from '@shared/rbac';
import { INSTALLER_PORTAL_ROLES, isAdminPortalActor, isInstallerActor, isPlatformActor } from '@shared/identity';
import { ForbiddenError } from '../../domain/errors/forbidden.error';
import { MaintenanceModeError } from '../../domain/errors/maintenance-mode.error';
import { AccountTypeDisabledError } from '../../domain/errors/account-type-disabled.error';
import {
  SESSION_POLICY_READER,
  type SessionPolicyReader,
} from '../../domain/ports/session-policy.port';

export type LoginCommand = {
  email: string;
  password: string;
};

export type LoginAudience = 'tenant' | 'system' | 'installer';

const AUDIENCE_REFUSALS: Record<LoginAudience, string> = {
  tenant: 'System accounts must use the system login endpoint',
  system: 'This endpoint is reserved for system accounts',
  installer: 'This endpoint is reserved for installers',
};

@Injectable()
export class LoginUseCase {
  constructor(
    @Inject(IDENTITY_PROVIDER)
    private readonly identityProvider: IdentityProvider,
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(SESSION_STORE)
    private readonly sessionStore: SessionStore,
    @Optional()
    @Inject(TenantOrganizationTypeReader)
    private readonly organizationTypes?: TenantOrganizationTypeReader,
    @Optional()
    @Inject(SESSION_POLICY_READER)
    private readonly policy?: SessionPolicyReader,
    @Optional()
    @Inject(PIN_REPOSITORY)
    private readonly pins?: PinRepository,
  ) {}

  async execute(command: LoginCommand) {
    const user = await this.identityProvider.verifyCredentials(
      command.email,
      command.password,
      'tenant',
    );

    this.assertAudience(user, 'tenant');

    return this.issueSession(user);
  }

  async executeForAudience(command: LoginCommand, audience: LoginAudience) {
    return this.issueSession(await this.verifyForAudience(command, audience));
  }

  /** Checks the password and the portal without opening a session yet. */
  /** `scope` picks the account where one login serves two: the installer app's installers and device partners. */
  async verifyForAudience(command: LoginCommand, audience: LoginAudience, scope?: AccountScope): Promise<AuthUser> {
    const user = await this.identityProvider.verifyCredentials(
      command.email,
      command.password,
      scope ?? (audience === 'system' ? 'admin' : audience),
    );
    this.assertAudience(user, audience);
    // Checked before a second-factor challenge too, so nobody types a code only to be turned away.
    await this.assertOpenFor(user);
    return user;
  }

  /** Each login admits only its own people; system and installer roles must be held in the system tenant. */
  admits(user: AuthUser, audience: LoginAudience): boolean {
    if (audience === 'tenant') {
      return !isSystemRole(user.role) && !isBackOfficeRole(user.role) && !INSTALLER_PORTAL_ROLES.includes(user.role);
    }
    if (audience === 'system') return isAdminPortalActor(user);
    return isInstallerActor(user);
  }

  private assertAudience(user: AuthUser, audience: LoginAudience) {
    if (!this.admits(user, audience)) throw new ForbiddenError(AUDIENCE_REFUSALS[audience]);
  }

  /** Maintenance mode keeps everyone but platform staff out; staff must stay able to switch it off. */
  async assertOpenFor(user: AuthUser): Promise<void> {
    if (isPlatformActor(user)) return;
    if (await this.policy?.maintenanceMode()) throw new MaintenanceModeError();
    if (this.policy?.accountTypeOpen && !(await this.policy.accountTypeOpen(user.tenantId))) {
      throw new AccountTypeDisabledError();
    }
  }

  async issueSession(user: AuthUser) {
    await this.assertOpenFor(user);
    const accessToken = this.tokenService.issueAccessToken(user);
    const refreshToken = this.tokenService.issueRefreshToken(user);

    // Same as GET /auth/me, so the mobile app needn't call it after signing in.
    const [, organizationType, pinHash, idleMinutes] = await Promise.all([
      this.sessionStore.save(refreshToken, user),
      this.organizationTypes?.of(user.tenantId),
      this.pins?.findHash(user.id),
      this.policy?.mobileIdleTimeoutMinutes?.(),
    ]);

    return {
      accessToken,
      refreshToken,
      expiresIn: 3600,
      user: {
        ...user.toPrimitives(),
        organizationType: organizationType ?? null,
        hasPin: pinHash != null,
        mobileSessionIdleDays: idleMinutes ? idleMinutes / (24 * 60) : null,
      },
    };
  }
}
