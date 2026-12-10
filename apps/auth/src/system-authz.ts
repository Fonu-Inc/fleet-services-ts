import { Role } from '@shared/rbac';
import { ForbiddenError } from './contexts/auth/session';
import { resolveActorUser } from './contexts/auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { SYSTEM_TENANT_ID } from '@shared/identity';

export const SYSTEM_VIEWER_ROLES = new Set<string>([
  Role.SUPER_ADMIN,
  Role.SYSTEM_ADMIN,
]);
export const SYSTEM_MUTATOR_ROLES = SYSTEM_VIEWER_ROLES;

/** Order management reviews and decides onboarding applications next to platform staff. */
export const APPLICATION_REVIEWER_ROLES = new Set<string>([...SYSTEM_VIEWER_ROLES, Role.ORDER_MANAGER]);
export const APPLICATION_DECIDER_ROLES = new Set<string>([...SYSTEM_MUTATOR_ROLES, Role.ORDER_MANAGER]);

/** Order management works on enterprise applications only; any other reads as not found. */
export function seesApplication(actor: { role: string }, application: { applicantType: string }): boolean {
  return actor.role !== Role.ORDER_MANAGER || application.applicantType === 'enterprise';
}

export async function ensureSystemActor(
  accessToken: string,
  tokenService: TokenService,
  userRepository: UserRepository,
  options?: {
    allowedRoles?: Set<string>;
    forbiddenMessage?: string;
  },
) {
  const actor = await resolveActorUser(
    accessToken,
    tokenService,
    userRepository,
  );
  const allowedRoles = options?.allowedRoles ?? SYSTEM_VIEWER_ROLES;
  if (actor.tenantId !== SYSTEM_TENANT_ID || !allowedRoles.has(actor.role)) {
    throw new ForbiddenError(
      options?.forbiddenMessage ??
        'You are not permitted to access this resource',
    );
  }
  return actor;
}
