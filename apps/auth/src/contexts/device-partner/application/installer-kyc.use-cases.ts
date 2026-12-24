import { Inject, Injectable } from '@nestjs/common';
import { TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import { INSTALLER_REPOSITORY, type InstallerRepository, type StoredInstaller } from '@auth/installation/domain/installer.repository';
import type { InstallerCapability } from '@auth/installation/domain/installer';
import { currentInstaller } from '@auth/installation/application/use-cases/support/current-installer';
import type { StoredKyc } from '../domain/kyc';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { KycService } from './kyc.service';

const ROW_FIELDS = ['firstName', 'lastName', 'email', 'phoneNumber'] as const;
const overlayOf = (i: StoredInstaller) => ({ firstName: i.firstName, lastName: i.lastName, email: i.email, phoneNumber: i.phoneNumber });

/** Once KYC is verified, the area and skills it holds become the ones assignment matches on. */
export async function applyVerifiedInstallerKyc(installers: InstallerRepository, record: StoredKyc): Promise<void> {
  if (record.subjectType !== 'installer' || record.status !== 'verified') return;
  const installer = await installers.findById(record.subjectId);
  if (!installer) return;
  const f = record.fields;
  await installers.save({
    ...installer,
    state: (f.state as string) ?? installer.state,
    city: (f.city as string) ?? installer.city,
    serviceAreas: f.state ? [f.state as string] : installer.serviceAreas,
    capabilities: (f.capabilities as InstallerCapability[]) ?? installer.capabilities,
    updatedAt: new Date(),
  });
}

/** The installer's own Get Started and KYC. Name, email and phone stay on the installer record and are edited in Profile. */
@Injectable()
export class InstallerKycUseCases {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(DevicePartnerRepository) private readonly partners: DevicePartnerRepository,
    @Inject(KycService) private readonly kyc: KycService,
  ) {}

  async getStarted(token: string) {
    const installer = await this.installer(token);
    const partner = installer.partnerId ? await this.partners.partner('id', installer.partnerId) : null;
    const kyc = this.kyc.view(await this.kyc.record('installer', installer.id), overlayOf(installer));
    return { partner: partner ? { id: partner.id, companyName: partner.companyName } : null, kyc, ready: kyc.status === 'verified' };
  }

  async get(token: string) {
    const installer = await this.installer(token);
    return this.kyc.view(await this.kyc.record('installer', installer.id), overlayOf(installer));
  }

  async save(token: string, input: Record<string, unknown>) {
    const installer = await this.installer(token);
    // Days and hours are the partner's to change once set; the form still sends them along.
    const stored = installer.partnerId ? (await this.kyc.record('installer', installer.id)).fields : {};
    const locked = ['workingDays', 'timeSlots'].filter((k) => Array.isArray(stored[k]) && stored[k].length);
    const fields = Object.fromEntries(Object.entries(input ?? {}).filter(([k]) => ![...ROW_FIELDS, ...locked].includes(k)));
    return this.settled(installer, await this.kyc.saveFields('installer', installer.id, fields, overlayOf(installer)));
  }

  async upload(token: string, type: string, file?: UploadedDocumentFile) {
    const installer = await this.installer(token);
    return this.settled(installer, await this.kyc.uploadDocument('installer', installer.id, type, file));
  }

  async submit(token: string) {
    const installer = await this.installer(token);
    return this.settled(installer, await this.kyc.submit('installer', installer.id, overlayOf(installer)));
  }

  async openLiveness(token: string) {
    return this.kyc.openLiveness('installer', (await this.installer(token)).id);
  }

  async livenessStatus(token: string) {
    return this.kyc.livenessStatus('installer', (await this.installer(token)).id);
  }

  async document(token: string, type: string) {
    const installer = await this.installer(token);
    return { url: await this.kyc.documentUrl('installer', installer.id, type) };
  }

  private async settled(installer: StoredInstaller, record: StoredKyc) {
    await applyVerifiedInstallerKyc(this.installers, record);
    return this.kyc.view(record, overlayOf(installer));
  }

  private installer(token: string) {
    return currentInstaller({ tokens: this.tokens, installers: this.installers }, token);
  }
}
