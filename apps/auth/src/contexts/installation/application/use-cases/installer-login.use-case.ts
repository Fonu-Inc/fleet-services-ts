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
import { PasskeyUseCases } from '../../../../passkeys.use-cases';
import { PinLogin } from '../../../../pin-login.use-case';
import { ENROLMENT_TTL_SECONDS } from '../../../../two-factor-login';
import {
  TwoFactorLogin,
  type CompletedLogin,
  type LoginStart,
  type PinChallenge,
  type VerifiedLogin,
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
    @Optional() @Inject(PasskeyUseCases) private readonly passkeys?: PasskeyUseCases,
  ) {}

  /** `account` is the identity asked for: partners sign in from /partner/auth, installers from /auth. `pinStep`: the app, whose sign-in ends with the PIN. */
  async execute(command: LoginCommand & { account?: 'installer' | 'partner'; pinStep?: boolean }): Promise<LoginStart> {
    const user = await this.login.verifyForAudience(command, 'installer', command.account ?? 'installer');
    const installer = await this.activeAccount(user.id, user.role);
    if (command.pinStep && this.pinLogin) return this.twoFactor.beginApp(user);
    const started = await this.twoFactor.begin('installer', user);
    if (started.kind === 'session') await this.passwordAccepted(installer, started.session);
    return started;
  }

  /** A session on the portal; on the app the PIN is still to come. */
  async completeTwoFactor(challengeToken: string, code: string): Promise<CompletedLogin | PinChallenge> {
    const verified = await this.twoFactor.verify('installer', challengeToken, code);
    if (!verified.app) return this.openSession(verified);
    const { user, recoveryCodes } = verified;
    await this.activeAccount(user.id, user.role);
    if (!recoveryCodes) return this.pinLogin!.begin(user);
    return { ...(await this.pinLogin!.begin(user, ENROLMENT_TTL_SECONDS)), recoveryCodes };
  }

  async completePasskey(challengeToken: string, credential: unknown): Promise<CompletedLogin> {
    return this.openSession(await this.twoFactor.verifyPasskey(challengeToken, credential));
  }

  async skipTwoFactor(challengeToken: string): Promise<PinChallenge> {
    const user = await this.twoFactor.skipEnrolment(challengeToken);
    await this.activeAccount(user.id, user.role);
    return this.pinLogin!.begin(user);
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

  private async openSession({ user, secondFactor }: VerifiedLogin): Promise<CompletedLogin> {
    const installer = await this.activeAccount(user.id, user.role);
    const session = await this.login.issueSession(user);
    await this.passwordAccepted(installer, session);
    return { session, secondFactor };
  }

  private async passwordAccepted(installer: StoredInstaller | null, session: CompletedLogin['session']): Promise<void> {
    if (!installer) return;
    await Promise.all([this.touch(installer), this.passkeys?.rememberPasswordSignIn(session.user.id, session.accessToken)]);
  }

  private async touch(installer: StoredInstaller | null): Promise<void> {
    if (!installer) return;
    const now = new Date();
    await this.installers.save({ ...installer, lastActivityAt: now, updatedAt: now });
  }
}
