import { Inject, Injectable, Optional } from '@nestjs/common';
import { Role } from '@shared/rbac';
import { DevicePartnerRepository } from '@auth/device-partner/infrastructure/device-partner.repository';
import { ForbiddenError } from '@auth/session/domain/errors/forbidden.error';
import {
  LoginUseCase,
  type LoginCommand,
} from '@auth/session/application/use-cases/login.use-case';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import { PinLogin } from '../../../../pin-login.use-case';
import {
  TwoFactorLogin,
  type CompletedLogin,
  type LoginStart,
} from '../../../../two-factor-login.use-case';

/**
 * Sign-in to the installer portal. The account must be an installer in the
 * system tenant, and the installer record behind it must be active: a
 * suspended installer is refused even while the account itself is enabled.
 * Checked again at the code step, since a suspension can land in between.
 */
@Injectable()
export class InstallerLoginUseCase {
  constructor(
    @Inject(LoginUseCase) private readonly login: LoginUseCase,
    @Inject(INSTALLER_REPOSITORY)
    private readonly installers: InstallerRepository,
    @Inject(TwoFactorLogin) private readonly twoFactor: TwoFactorLogin,
    // Optional only for direct construction in tests; Nest always supplies it.
    @Optional() @Inject(DevicePartnerRepository) private readonly partners?: DevicePartnerRepository,
    @Optional() @Inject(PinLogin) private readonly pinLogin?: PinLogin,
  ) {}

  /** `account` is the identity asked for: partners sign in from /partner/auth, installers from /auth. `pinStep`: the app asks for the PIN step. */
  async execute(command: LoginCommand & { account?: 'installer' | 'partner'; pinStep?: boolean }): Promise<LoginStart> {
    const user = await this.login.verifyForAudience(command, 'installer', command.account ?? 'installer');
    const installer = await this.activeAccount(user.id, user.role);
    if (command.pinStep && this.pinLogin) {
      return (await this.twoFactor.codeOwed('installer', user)) ?? this.pinLogin.begin(user);
    }
    const started = await this.twoFactor.begin('installer', user);
    if (started.kind === 'session') await this.touch(installer);
    return started;
  }

  async completeTwoFactor(challengeToken: string, code: string): Promise<CompletedLogin> {
    const { user, secondFactor } = await this.twoFactor.verify('installer', challengeToken, code);
    const installer = await this.activeAccount(user.id, user.role);
    const session = await this.login.issueSession(user);
    await this.touch(installer);
    return { session, secondFactor };
  }

  async completePin(challengeToken: string, pin: string): Promise<CompletedLogin['session']> {
    const step = await this.pinLogin!.read(challengeToken);
    const installer = await this.activeAccount(step.user.id, step.user.role);
    await this.pinLogin!.finish(step, pin);
    const session = await this.login.issueSession(step.user);
    await this.touch(installer);
    return session;
  }

  /** A device partner signs in here too; it has no installer record to touch. */
  private async activeAccount(userId: string, role: string): Promise<StoredInstaller | null> {
    if (role !== Role.DEVICE_PARTNER) return this.activeInstaller(userId);
    const partner = await this.partners?.partner('user_id', userId);
    if (partner?.status !== 'active') throw new ForbiddenError('This endpoint is reserved for installers');
    return null;
  }

  private async activeInstaller(userId: string): Promise<StoredInstaller> {
    const installer = await this.installers.findByUserId(userId);
    if (installer?.status !== 'active') {
      throw new ForbiddenError('This endpoint is reserved for installers');
    }
    return installer;
  }

  private async touch(installer: StoredInstaller | null): Promise<void> {
    if (!installer) return;
    const now = new Date();
    await this.installers.save({ ...installer, lastActivityAt: now, updatedAt: now });
  }
}
