import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  InstallerAccounts,
  InvitedInstaller,
} from '@auth/session/domain/ports/installer-accounts.port';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
} from '@auth/installation/domain/installer.repository';
import { DevicePartnerRepository } from '@auth/device-partner/infrastructure/device-partner.repository';

/** Installer-portal invitees: field installers and device partners. */
@Injectable()
export class InstallerAccountsAdapter implements InstallerAccounts {
  constructor(
    @Inject(INSTALLER_REPOSITORY)
    private readonly installers: InstallerRepository,
    // Optional only for direct construction in tests; Nest always supplies it.
    @Optional() @Inject(DevicePartnerRepository)
    private readonly partners?: DevicePartnerRepository,
  ) {}

  async invited(email: string): Promise<InvitedInstaller | null> {
    const partner = await this.partners?.partner('email', email);
    if (partner) return partner.status === 'invited' && !partner.userId ? { fullName: partner.contactName } : null;
    const installer = await this.installers.findByEmail(email);
    if (installer?.status !== 'invited' || installer.userId) return null;
    return { fullName: installer.fullName };
  }

  async activate(email: string, userId: string): Promise<void> {
    const now = new Date();
    const partner = await this.partners?.partner('email', email);
    if (partner) {
      await this.partners!.savePartner({ ...partner, userId, status: 'active', updatedAt: now });
      return;
    }
    const installer = await this.installers.findByEmail(email);
    if (!installer) return;
    await this.installers.save({
      ...installer,
      userId,
      status: 'active',
      lastActivityAt: now,
      updatedAt: now,
    });
  }
}
