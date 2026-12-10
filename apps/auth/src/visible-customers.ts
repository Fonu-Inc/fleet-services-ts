import { SYSTEM_TENANT_ID } from '@shared/identity';
import { resolveActorUser } from './contexts/auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import type { ListSystemTenantsUseCase } from './list-system-tenants.use-case';
import { ensureSystemActor } from './system-authz';

/**
 * The customers a caller may see on a screen outside the tenant list: null for
 * platform staff (every customer), or the ids in a back-office caller's scope
 * when their role is one of `backOfficeRoles`. Anyone else is refused.
 */
export async function customersInScope(input: {
  accessToken: string;
  tokenService: TokenService;
  users: UserRepository;
  tenants?: Pick<ListSystemTenantsUseCase, 'listVisible'>;
  backOfficeRoles: readonly string[];
  forbiddenMessage: string;
}): Promise<ReadonlySet<string> | null> {
  const actor = await resolveActorUser(input.accessToken, input.tokenService, input.users);
  if (input.tenants && actor.tenantId === SYSTEM_TENANT_ID && input.backOfficeRoles.includes(actor.role)) {
    return new Set((await input.tenants.listVisible(input.accessToken)).map((tenant) => tenant.id));
  }
  await ensureSystemActor(input.accessToken, input.tokenService, input.users, {
    forbiddenMessage: input.forbiddenMessage,
  });
  return null;
}
