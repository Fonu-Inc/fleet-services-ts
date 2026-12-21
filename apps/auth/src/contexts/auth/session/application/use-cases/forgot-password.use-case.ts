import { ACCOUNT_SCOPES, type AccountScope } from "@shared/access";
import { Inject, Injectable } from "@nestjs/common";
import { AUTH_NOTIFIER, type AuthNotifier } from "@auth/session/domain/ports/auth-notifier.port";
import { ID_GENERATOR, type IdGenerator } from "@auth/session/domain/ports/id-generator.port";
import { USER_REPOSITORY, type StoredUser, type UserRepository } from "../../domain/ports/user-repository.port";
import { PASSWORD_RESET_STORE, type PasswordResetStore } from "../../domain/ports/password-reset-store.port";

export type ForgotPasswordCommand = {
  identifier: string;
  /** The app asking; left out, each account the email has gets its own link. */
  portal?: AccountScope;
};

export const PASSWORD_RESET_SENT = "If an account uses that email, a password reset link is on its way.";

@Injectable()
export class ForgotPasswordUseCase {
  constructor(
    @Inject(USER_REPOSITORY)
    private readonly userRepo: UserRepository,
    @Inject(PASSWORD_RESET_STORE)
    private readonly resetStore: PasswordResetStore,
    @Inject(AUTH_NOTIFIER)
    private readonly notifier: AuthNotifier,
    @Inject(ID_GENERATOR)
    private readonly idGenerator: IdGenerator,
  ) {}

  // Same answer for a known and an unknown address, so this cannot enumerate accounts.
  async execute(command: ForgotPasswordCommand) {
    const found = await Promise.all((command.portal ? [command.portal] : ACCOUNT_SCOPES).map((p) => this.userRepo.findByEmail(command.identifier, p)));
    const users = found.filter((u): u is NonNullable<typeof u> => u !== null);
    for (const user of users) await this.sendReset(command.identifier, user);
    return { message: PASSWORD_RESET_SENT, users: users.map((u) => ({ id: u.id, tenantId: u.tenantId, email: u.email })) };
  }

  private async sendReset(email: string, user: StoredUser) {
    const token = this.idGenerator.generate();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    await this.resetStore.save({
      id: this.idGenerator.generate(),
      userId: user.id,
      token,
      method: "email",
      code: null,
      used: false,
      expiresAt,
      createdAt: new Date(),
    });

    await this.notifier.sendPasswordResetEmail({
      email,
      resetToken: token,
      role: user.role,
    });
  }
}
