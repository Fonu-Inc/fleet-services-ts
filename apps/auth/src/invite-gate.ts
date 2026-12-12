import { ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import { Permission, Role, hasPermission } from '@shared/rbac';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { FeatureFlagsService } from './feature-flags.service';

export type InviteEntity = 'enterprise' | 'owner_operator' | 'partners' | 'installers' | 'admins';

/** Answered as it is: it names what is switched off, not a route. */
export class InvitesDisabledError extends ForbiddenException {
  readonly code = 'invites_disabled';

  constructor() {
    super({ message: 'Invites are switched off right now.', code: 'invites_disabled' });
    this.name = 'InvitesDisabledError';
  }
}

/** Sending or resending an invite needs `invites` and the entity's own flag on. */
@Injectable()
export class InviteGate {
  constructor(@Optional() @Inject(FeatureFlagsService) private readonly flags?: FeatureFlagsService) {}

  async assertOpen(entity: InviteEntity): Promise<void> {
    if (this.flags && !(await this.flags.isOn(`invites_${entity}`))) throw new InvitesDisabledError();
  }

  /** The flag an invite is accepted under; a tenant's first-admin setup link is onboarding, not an invite. */
  static entityOfInvite(role: string, tenantId: string, organizationType: string | null | undefined): InviteEntity | null {
    if (role === Role.DEVICE_PARTNER) return 'partners';
    if (role === Role.INSTALLER) return 'installers';
    if (tenantId === SYSTEM_TENANT_ID) return 'admins';
    if (role === Role.ENTERPRISE_ADMIN || role === Role.OWNER_OPERATOR) return null;
    return InviteGate.entityOf(organizationType);
  }

  /** Owner operators invite only while their invites flag is on, which assertOpen checks. */
  static mayInvite(role: string): boolean {
    return role === Role.OWNER_OPERATOR || hasPermission(role as Role, Permission.USER_INVITE);
  }

  /** A tenant's own invites follow its account type. */
  static entityOf(organizationType: string | null | undefined): InviteEntity {
    return organizationType === 'owner_operator' ? 'owner_operator' : 'enterprise';
  }
}
