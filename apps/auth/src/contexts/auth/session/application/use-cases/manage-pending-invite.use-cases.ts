import { Inject, Injectable } from "@nestjs/common";
import { INVITABLE_ROLES, Permission, Role, hasPermission } from "@shared/rbac";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { ForbiddenError } from "../../domain/errors/forbidden.error";
import { InviteGate } from "../../../../../invite-gate";
import { InviteNotFoundError } from "../../domain/errors/invite-not-found.error";
import { GRANT_CHECK, type GrantCheck } from "../../domain/ports/grant-check.port";
import {
  INVITE_REPOSITORY,
  type InviteRepository,
  type StoredInvite,
} from "../../domain/ports/invite-repository.port";
import { TOKEN_SERVICE, type TokenService } from "../../domain/ports/token-service.port";
import { USER_REPOSITORY, type UserRepository } from "../../domain/ports/user-repository.port";
import { resolveActorUser } from "./support/resolve-actor-user";

/** A pending invite of the caller's own tenant, or not found: another tenant's invite is never confirmed to exist. */
async function pendingInviteOfActor(
  deps: { tokenService: TokenService; userRepo: UserRepository; inviteRepo: InviteRepository },
  accessToken: string,
  inviteId: string,
) {
  const actor = await resolveActorUser(accessToken, deps.tokenService, deps.userRepo);
  if (!InviteGate.mayInvite(actor.role as Role)) {
    throw new ForbiddenError();
  }
  if (actor.tenantId === SYSTEM_TENANT_ID) {
    throw new ForbiddenError("System accounts must use the system admin endpoints");
  }

  const invite = await deps.inviteRepo.findById(inviteId);
  if (!invite || invite.tenantId !== actor.tenantId || invite.status !== "pending") {
    throw new InviteNotFoundError();
  }
  return { actor, invite };
}

function inviteView(invite: StoredInvite) {
  return {
    inviteId: invite.id,
    email: invite.email,
    role: invite.role,
  };
}

/** Withdraws a pending invite. The row goes, so its link stops validating and cannot register. */
@Injectable()
export class RevokePendingInviteUseCase {
  constructor(
    @Inject(INVITE_REPOSITORY) private readonly inviteRepo: InviteRepository,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepo: UserRepository,
  ) {}

  private deps() {
    return { tokenService: this.tokenService, userRepo: this.userRepo, inviteRepo: this.inviteRepo };
  }

  async execute(command: { accessToken: string; inviteId: string }) {
    const { invite } = await pendingInviteOfActor(this.deps(), command.accessToken, command.inviteId);
    await this.inviteRepo.deleteById(invite.id);
    return { message: "Invitation revoked", ...inviteView(invite) };
  }
}

/** Changes the role a pending invite will grant. The link already sent keeps working. */
@Injectable()
export class UpdatePendingInviteUseCase {
  constructor(
    @Inject(INVITE_REPOSITORY) private readonly inviteRepo: InviteRepository,
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepo: UserRepository,
    @Inject(GRANT_CHECK) private readonly grants: GrantCheck,
  ) {}

  private deps() {
    return { tokenService: this.tokenService, userRepo: this.userRepo, inviteRepo: this.inviteRepo };
  }

  async execute(command: { accessToken: string; inviteId: string; role: string }) {
    const { actor, invite } = await pendingInviteOfActor(this.deps(), command.accessToken, command.inviteId);

    if (!(INVITABLE_ROLES as readonly string[]).includes(command.role)) {
      throw new ForbiddenError("Cannot invite users with this role");
    }
    if (!(await this.grants.mayGrantRole(actor.id, command.role))) {
      throw new ForbiddenError("Cannot grant this role");
    }

    const updated: StoredInvite = { ...invite, role: command.role };
    await this.inviteRepo.save(updated);
    return { message: "Invitation updated", previousRole: invite.role, ...inviteView(updated) };
  }
}
