import { Role } from '@shared/rbac';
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

  async invited(email: string, role: string): Promise<InvitedInstaller | null> {
    if (role === Role.DEVICE_PARTNER) {
      const partner = await this.partners?.partner('email', email);
      return partner?.status === 'invited' && !partner.userId ? { fullName: partner.contactName, partnerName: null } : null;
    }
    const installer = await this.installers.findByEmail(email);
    if (installer?.status !== 'invited' || installer.userId) return null;
    const partner = installer.partnerId ? await this.partners?.partner('id', installer.partnerId) : null;
    return { fullName: installer.fullName, partnerName: partner?.companyName ?? null };
  }

  async activate(email: string, userId: string, role: string): Promise<void> {
    const now = new Date();
    if (role === Role.DEVICE_PARTNER) {
      const partner = await this.partners?.partner('email', email);
      if (partner) await this.partners!.savePartner({ ...partner, userId, status: 'active', updatedAt: now });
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
