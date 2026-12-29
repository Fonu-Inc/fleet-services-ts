import type { Provider } from '@nestjs/common';
import { AdminDevicePartnersUseCases } from './application/admin-device-partners.use-cases';
import { DeviceApprovalAlertsService } from './application/device-approval-alerts.service';
import { InstallerKycUseCases } from './application/installer-kyc.use-cases';
import { KycService } from './application/kyc.service';
import { KycDocumentChecks } from './application/kyc-document-checks';
import { PartnerPortalUseCases } from './application/partner-portal.use-cases';
import { PartnerDeviceRequestsUseCases } from './application/partner-device-requests.use-cases';
import { DeviceRequestRouting } from './application/device-request-routing';
import { PartnerAccountUseCases } from './application/partner-account.use-cases';
import { PartnerSupportUseCases } from './application/partner-support.use-cases';
import { PartnerNotificationDigestSweep } from './application/partner-notification-digest.sweep';
import { KYC_VERIFIER } from './domain/kyc';
import { DevicePartnerRepository } from './infrastructure/device-partner.repository';
import { EngineKycVerifier } from './infrastructure/engine-kyc-verifier';
import { DevicePartnerKycSweep } from './infrastructure/device-partner-kyc.sweep';
import { DevicePartnerKycListener } from './application/device-partner-kyc.listener';
import { SqlInstallerPool } from './infrastructure/sql-installer-pool';
import { SqlInstallerProfiles } from './infrastructure/sql-installer-profiles';
import { SqlInstallerReports } from './infrastructure/sql-installer-reports';
import { INSTALLER_POOL } from '@auth/installation/domain/ports/installer-pool.port';
import { PARTNER_JOB_ALERTS } from '@auth/installation/domain/ports/partner-job-alerts.port';
import { PartnerJobAlertsService } from './application/partner-job-alerts.service';
import { INSTALLER_PROFILES } from '@auth/installation/domain/ports/installer-profiles.port';
import { INSTALLER_REPORTS } from '@auth/installation/domain/ports/installer-reports.port';

export const devicePartnerProviders: Provider[] = [
  DevicePartnerRepository,
  KycService,
  KycDocumentChecks,
  { provide: KYC_VERIFIER, useClass: EngineKycVerifier },
  DevicePartnerKycListener,
  DevicePartnerKycSweep,
  AdminDevicePartnersUseCases,
  PartnerPortalUseCases,
  PartnerDeviceRequestsUseCases,
  DeviceRequestRouting,
  PartnerAccountUseCases,
  PartnerSupportUseCases,
  PartnerNotificationDigestSweep,
  InstallerKycUseCases,
  DeviceApprovalAlertsService,
  { provide: INSTALLER_POOL, useClass: SqlInstallerPool },
  { provide: INSTALLER_PROFILES, useClass: SqlInstallerProfiles },
  { provide: INSTALLER_REPORTS, useClass: SqlInstallerReports },
  { provide: PARTNER_JOB_ALERTS, useClass: PartnerJobAlertsService },
];
