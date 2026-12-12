import { Inject, Injectable, Optional } from '@nestjs/common';
import { Role, STAFF_ROLES } from '@shared/rbac';
import {
  AUTH_NOTIFIER,
  EmailTakenError,
  ID_GENERATOR,
  INVITE_REPOSITORY,
  TOKEN_SERVICE,
  USER_REPOSITORY,
} from './contexts/auth/session';
import type { AuthNotifier } from './contexts/auth/session/domain/ports/auth-notifier.port';
import type { IdGenerator } from './contexts/auth/session/domain/ports/id-generator.port';
import type { InviteRepository } from './contexts/auth/session/domain/ports/invite-repository.port';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { ensureSystemActor } from './system-authz';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { InviteGate } from './invite-gate';

const SUPER_ADMIN_ONLY = new Set<string>([Role.SUPER_ADMIN]);

export class InvalidStaffInviteRoleError extends Error {
  constructor() {
    super('role must be a staff role');
  }
}
const INVITE_TTL_MS = 72 * 60 * 60 * 1000;

export type CreateSystemAdminInviteCommand = {
  accessToken: string;
  email: string;
  /** A staff role; defaults to SYSTEM_ADMIN. Only a super admin invites, and they hold every role. */
  role?: string;
  fullName?: string;
};

@Injectable()
export class CreateSystemAdminInviteUseCase {
  constructor(
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepository: UserRepository,
    @Inject(INVITE_REPOSITORY)
    private readonly inviteRepository: InviteRepository,
    @Inject(AUTH_NOTIFIER)
    private readonly notifier: AuthNotifier,
    @Inject(ID_GENERATOR)
    private readonly idGenerator: IdGenerator,
    @Optional() @Inject(InviteGate) private readonly inviteGate?: InviteGate,
  ) {}

  async execute(command: CreateSystemAdminInviteCommand) {
    const actor = await ensureSystemActor(
      command.accessToken,
      this.tokenService,
      this.userRepository,
      {
        allowedRoles: SUPER_ADMIN_ONLY,
        forbiddenMessage: 'Only the super admin can invite system admins',
      },
    );
    await this.inviteGate?.assertOpen('admins');

    const role = (command.role ?? Role.SYSTEM_ADMIN) as Role;
    if (!(STAFF_ROLES as readonly string[]).includes(role)) throw new InvalidStaffInviteRoleError();

    const email = command.email.trim().toLowerCase();
    const [existingUser, existingInvite] = await Promise.all([
      this.userRepository.findByEmail(email, 'admin'),
      this.inviteRepository.findByEmail(email, 'admin'),
    ]);
    if (existingUser || existingInvite) {
      throw new EmailTakenError();
    }

    const now = new Date();
    const invite = {
      id: this.idGenerator.generate(),
      email,
      role,
      tenantId: SYSTEM_TENANT_ID,
      token: this.idGenerator.generate(),
      invitedBy: actor.id,
      status: 'pending' as const,
      expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
      createdAt: now,
      fullName: command.fullName,
    };

    await this.inviteRepository.save(invite);
    await this.notifier.sendPlatformInviteEmail({
      email: invite.email,
      role: invite.role,
      inviteToken: invite.token,
    });

    return {
      status: true,
      message: 'System admin invitation sent',
      data: {
        id: invite.id,
        email: invite.email,
        role: invite.role,
        tenantId: invite.tenantId,
        invitedBy: invite.invitedBy,
        expiresAt: invite.expiresAt.toISOString(),
        createdAt: invite.createdAt.toISOString(),
      },
    };
  }
}
