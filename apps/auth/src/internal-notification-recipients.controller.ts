import { Controller, Get, Headers, Inject, Query, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Portals, hasNoTenantAccess } from '@shared/access';
import { USER_REPOSITORY } from './contexts/auth/session';
import { normalizeStoredUser, type UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { InternalCallerService, type IncomingHeaders } from './internal-caller.service';
import { AccessResolver } from './access-resolver';
import { TENANT_ONBOARDING_REPOSITORY, type TenantOnboardingRepository } from './tenant-onboarding.repository';

function csv(value: string | undefined): Set<string> | null {
  const items = (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  return items.length ? new Set(items) : null;
}

/** Only the on/off switches: other services read preferences as a map of booleans. */
function switchesOf(preferences: object | undefined): Record<string, boolean> {
  return Object.fromEntries(Object.entries(preferences ?? {}).filter(([, value]) => typeof value === 'boolean'));
}

/** Who in a tenant can be notified, for the notification and fleet services. Auth owns the users and their toggles. */
@ApiExcludeController()
@Portals('service')
@Controller('internal/notification-recipients')
export class InternalNotificationRecipientsController {
  constructor(
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(TENANT_ONBOARDING_REPOSITORY) private readonly onboarding: TenantOnboardingRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
  ) {}

  @Get()
  async recipients(
    @Headers() headers: IncomingHeaders,
    @Query('userIds') userIds?: string,
    @Query('roles') roles?: string,
  ) {
    const tenantId = await this.callers.tenantFor(headers, ['notification', 'fleet']);
    if (!tenantId) throw new UnauthorizedException('Invalid service token');

    const ids = csv(userIds);
    const wanted = csv(roles);
    const [users, onboarding] = await Promise.all([
      this.users.findAllByTenant(tenantId),
      this.onboarding.findByTenantId(tenantId),
    ]);
    const organizationType = onboarding?.organizationType ?? null;

    const candidates = users
      .map(normalizeStoredUser)
      .filter((user) => user.accountStatus !== 'disabled' && !hasNoTenantAccess(user.role, organizationType))
      .filter((user) => !ids || ids.has(user.id))
      .filter((user) => !wanted || wanted.has(user.role));
    // Resolved access, so a switched-off feature, a custom role or a removal also stops what reaches them.
    const resolved = await Promise.all(candidates.map((user) => this.access.resolve(this.users, user.id)));
    const data = candidates.flatMap((user, i) => {
      const access = resolved[i];
      if (!access?.active) return [];
      return [{
        id: user.id,
        email: user.email,
        phoneNumber: user.profile?.phoneNumber ?? null,
        role: user.role,
        organizationType,
        preferences: switchesOf(user.notificationPreferences),
        drivingInsightsFrequency: user.notificationPreferences?.drivingInsightsFrequency ?? 'weekly',
        permissions: access.permissions,
      }];
    });
    return { status: true, message: 'success', data };
  }
}
