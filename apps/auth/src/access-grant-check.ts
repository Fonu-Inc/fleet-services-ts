import { Inject, Injectable } from '@nestjs/common';
import { predefinedRole } from '@shared/access';
import { Role, isOwnerOperatorLedOrganisation } from '@shared/rbac';
import { AccessResolver, withOrganizationGrants } from './access-resolver';
import { USER_REPOSITORY } from './contexts/auth/session';
import type { GrantCheck } from './contexts/auth/session/domain/ports/grant-check.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';

@Injectable()
export class AccessGrantCheck implements GrantCheck {
  constructor(
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
  ) {}

  async mayGrantRole(actorUserId: string, role: string): Promise<boolean> {
    const bundle = predefinedRole(role);
    const actor = await this.access.resolve(this.users, actorUserId);
    if (!bundle || !actor?.active) return false;
    // OWNER_OPERATOR heads its own organisation; nobody is brought into another one with it.
    if (role === Role.OWNER_OPERATOR && !isOwnerOperatorLedOrganisation(actor.organizationType)) return false;
    // Judged by what the role would carry in this organisation, not its bare bundle.
    const granted = withOrganizationGrants({ role, customRoleId: null }, [...bundle.permissions], actor.organizationType);
    return granted.every((permission) => actor.permissions.includes(permission));
  }
}
