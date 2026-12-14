import { Inject, Injectable, Optional } from "@nestjs/common";
import { Role, INVITABLE_ROLES, hasPermission, Permission } from "@shared/rbac";
import { AUTH_NOTIFIER, type AuthNotifier } from "@auth/session/domain/ports/auth-notifier.port";
import { ID_GENERATOR, type IdGenerator } from "@auth/session/domain/ports/id-generator.port";
import { INVITE_REPOSITORY, type InviteRepository } from "../../domain/ports/invite-repository.port";
import { USER_REPOSITORY, type UserRepository } from "../../domain/ports/user-repository.port";
import { EmailTakenError } from "../../domain/errors/email-taken.error";
import { TOKEN_SERVICE, type TokenService } from "../../domain/ports/token-service.port";
import { ForbiddenError } from "../../domain/errors/forbidden.error";
import { GRANT_CHECK, type GrantCheck } from "../../domain/ports/grant-check.port";
import { resolveActorUser } from "./support/resolve-actor-user";
import { InviteGate } from "../../../../../invite-gate";
import { TenantOrganizationTypeReader } from "../../../../../tenant-organization-type.reader";

export type InviteUserCommand = {
  email: string;
  role: string;
  accessToken: string;
  fullName?: string;
};

@Injectable()
export class InviteUserUseCase {
  constructor(
    @Inject(INVITE_REPOSITORY)
    private readonly inviteRepo: InviteRepository,
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(AUTH_NOTIFIER)
    private readonly notifier: AuthNotifier,
    @Inject(ID_GENERATOR)
    private readonly idGenerator: IdGenerator,
    @Inject(USER_REPOSITORY)
    private readonly userRepo: UserRepository,
    @Inject(GRANT_CHECK)
    private readonly grants: GrantCheck,
    @Optional() @Inject(InviteGate) private readonly inviteGate?: InviteGate,
    @Optional() @Inject(TenantOrganizationTypeReader) private readonly organizationTypes?: TenantOrganizationTypeReader,
  ) {}

  async execute(command: InviteUserCommand) {
    const caller = await resolveActorUser(command.accessToken, this.tokenService, this.userRepo);

    const callerRole = caller.role as Role;
    await this.inviteGate?.assertOpen(InviteGate.entityOf(await this.organizationTypes?.of(caller.tenantId)));
    if (!InviteGate.mayInvite(callerRole)) {
      throw new ForbiddenError();
    }

    const targetRole = command.role as Role;
    if (!(INVITABLE_ROLES as readonly string[]).includes(targetRole)) {
      throw new ForbiddenError("Cannot invite users with this role");
    }

    // No granting what you don't have.
    if (!(await this.grants.mayGrantRole(caller.id, targetRole))) {
      throw new ForbiddenError("Cannot grant this role");
    }

    const email = command.email.trim().toLowerCase();

    // As registration does: one address must not hold both a verification and an invite token.
    const existingUser = await this.userRepo.findByEmail(email, "tenant");
    if (existingUser) throw new EmailTakenError();

    const existing = await this.inviteRepo.findPendingByEmailForTenant(
      caller.tenantId,
      email,
    );

    const token = this.idGenerator.generate();
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);

    // Re-inviting refreshes the pending invite instead of adding a duplicate row.
    await this.inviteRepo.save({
      id: existing?.id ?? this.idGenerator.generate(),
      email,
      role: targetRole,
      tenantId: caller.tenantId,
      token,
      invitedBy: caller.id,
      status: "pending",
      expiresAt,
      createdAt: new Date(),
      fullName: command.fullName,
    });

    await this.notifier.sendTenantInviteEmail({
      email,
      role: targetRole,
      inviteToken: token,
    });

    return { message: "Invitation sent", email, role: targetRole };
  }
}
