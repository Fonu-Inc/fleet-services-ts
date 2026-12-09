import { Inject, Injectable } from "@nestjs/common";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { AuthUser } from "../../domain/entities/auth-user.entity";
import { ForbiddenError } from "../../domain/errors/forbidden.error";
import { IncorrectCurrentPasswordError } from "../../domain/errors/incorrect-current-password.error";
import { PASSWORD_HASHER, type PasswordHasher } from "../../domain/ports/password-hasher.port";
import { SESSION_STORE, type SessionStore } from "../../domain/ports/session-store.port";
import { TOKEN_SERVICE, type TokenService } from "../../domain/ports/token-service.port";
import { USER_REPOSITORY, type UserRepository } from "../../domain/ports/user-repository.port";
import { LoginUseCase } from "./login.use-case";
import { resolveActorUser } from "./support/resolve-actor-user";

export type ChangePasswordCommand = {
  accessToken: string;
  currentPassword: string;
  newPassword: string;
};

/**
 * A tenant user's own password change. Every session of theirs ends, this one
 * included, and the caller gets a fresh pair, as the system and installer
 * routes do.
 */
@Injectable()
export class ChangePasswordUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepo: UserRepository,
    @Inject(SESSION_STORE) private readonly sessionStore: SessionStore,
    @Inject(PASSWORD_HASHER) private readonly passwordHasher: PasswordHasher,
    @Inject(LoginUseCase) private readonly login: LoginUseCase,
  ) {}

  async execute(command: ChangePasswordCommand) {
    const actor = await resolveActorUser(command.accessToken, this.tokenService, this.userRepo);
    if (actor.tenantId === SYSTEM_TENANT_ID) {
      throw new ForbiddenError("System accounts must use the system change-password endpoint");
    }

    if (!(await this.passwordHasher.verify(command.currentPassword, actor.passwordHash))) {
      throw new IncorrectCurrentPasswordError();
    }
    if (command.newPassword === command.currentPassword) {
      throw new IncorrectCurrentPasswordError("Choose a password different from your current one", "newPassword");
    }

    await this.userRepo.updatePassword(actor.id, await this.passwordHasher.hash(command.newPassword));
    await this.sessionStore.deleteAllForUser(actor.id);

    return this.login.issueSession(
      AuthUser.create({ id: actor.id, email: actor.email, role: actor.role, tenantId: actor.tenantId }),
    );
  }
}
