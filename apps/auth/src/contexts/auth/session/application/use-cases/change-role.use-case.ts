import { Inject, Injectable } from "@nestjs/common";
import { Role, hasPermission, isTenantRole, Permission } from "@shared/rbac";
import { USER_REPOSITORY, type UserRepository } from "../../domain/ports/user-repository.port";
import { TOKEN_SERVICE, type TokenService } from "../../domain/ports/token-service.port";
import { SESSION_STORE, type SessionStore } from "../../domain/ports/session-store.port";
import { ForbiddenError } from "../../domain/errors/forbidden.error";
import { GRANT_CHECK, type GrantCheck } from "../../domain/ports/grant-check.port";
import { InvalidAccessTokenError } from "../../domain/errors/invalid-access-token.error";
import { UserNotFoundError } from "../../domain/errors/user-not-found.error";
import { SYSTEM_TENANT_ID } from "@shared/identity";


export type ChangeRoleCommand = {
  targetUserId: string;
  newRole: string;
  accessToken: string;
};

@Injectable()
export class ChangeRoleUseCase {
  constructor(
    @Inject(USER_REPOSITORY)
    private readonly userRepo: UserRepository,
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(SESSION_STORE)
    private readonly sessionStore: SessionStore,
    @Inject(GRANT_CHECK)
    private readonly grants: GrantCheck,
  ) {}

  async execute(command: ChangeRoleCommand) {
    const caller = this.tokenService.resolveAccessToken(command.accessToken);
    if (!caller) throw new InvalidAccessTokenError();

    const callerRole = caller.role as Role;
    if (!hasPermission(callerRole, Permission.USER_ROLE_CHANGE)) {
      throw new ForbiddenError();
    }
    if (caller.tenantId === SYSTEM_TENANT_ID) {
      throw new ForbiddenError("System accounts must use the system admin endpoints");
    }

    const target = await this.userRepo.findById(command.targetUserId);
    if (!target) throw new UserNotFoundError();

    if (target.tenantId !== caller.tenantId) {
      throw new ForbiddenError("Cannot change roles for users outside your tenant");
    }
    if (target.tenantId === SYSTEM_TENANT_ID) {
      throw new ForbiddenError("System accounts cannot be managed through tenant organization endpoints");
    }

    // An allow-list rather than a list of forbidden roles: a role added later
    // is refused here until someone decides a tenant may hold it.
    const newRole = command.newRole as Role;
    if (!isTenantRole(newRole)) {
      throw new ForbiddenError("Cannot assign this role through tenant organization endpoints");
    }

    // No granting what you don't have.
    if (!(await this.grants.mayGrantRole(caller.id, newRole))) {
      throw new ForbiddenError("Cannot grant this role");
    }

    await this.userRepo.updateRole(command.targetUserId, newRole);

    await this.sessionStore.deleteAllForUser(command.targetUserId);

    return {
      message: "Role updated successfully",
      userId: command.targetUserId,
      newRole,
    };
  }
}
