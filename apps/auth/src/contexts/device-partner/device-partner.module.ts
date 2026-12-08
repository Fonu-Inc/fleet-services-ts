import type { Provider } from '@nestjs/common';
import { AdminDevicePartnersUseCases } from './application/admin-device-partners.use-cases';
import { DeviceApprovalAlertsService } from './application/device-approval-alerts.service';
import { InstallerKycUseCases } from './application/installer-kyc.use-cases';
import { KycService } from './application/kyc.service';
import { PartnerPortalUseCases } from './application/partner-portal.use-cases';
import { KYC_VERIFIER } from './domain/kyc';
import { DevicePartnerRepository } from './infrastructure/device-partner.repository';
import { RegistryKycVerifier } from './infrastructure/registry-kyc-verifier';
import { SqlInstallerPool } from './infrastructure/sql-installer-pool';
import { INSTALLER_POOL } from '@auth/installation/domain/ports/installer-pool.port';

export const devicePartnerProviders: Provider[] = [
  DevicePartnerRepository,
  KycService,
  { provide: KYC_VERIFIER, useClass: RegistryKycVerifier },
  AdminDevicePartnersUseCases,
  PartnerPortalUseCases,
  InstallerKycUseCases,
  DeviceApprovalAlertsService,
  { provide: INSTALLER_POOL, useClass: SqlInstallerPool },
];
