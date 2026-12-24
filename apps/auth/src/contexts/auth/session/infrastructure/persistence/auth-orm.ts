import { MikroORM } from '@mikro-orm/postgresql';
import { ROLE_SEED_ROWS, roleToId } from '@shared/rbac';
import { retryDbConnect, runMigrationsExclusively, slowQueryLogger } from "@shared/db";
import {
  InstallationChecklistTickRecordSchema,
  InstallationDeviceAssignmentRecordSchema,
  InstallationEvidenceRecordSchema,
  InstallationOfferRejectionRecordSchema,
  InstallationFeedbackRecordSchema,
  InstallationOrderRecordSchema,
  InstallerNotificationRecordSchema,
  InstallerRecordSchema,
} from '@auth/installation/infrastructure/persistence/installation-orm';
import {
  OnboardingPaymentRecordSchema,
  OnboardingVerificationResultRecordSchema,
  OnboardingIdentityClaimRecordSchema,
  IndemnitySignatureRecordSchema,
  IndemnityTemplateRecordSchema,
  M2mLicensePlanRecordSchema,
  BillingPriceChangeRecordSchema,
  BillingSettingRecordSchema,
  OnboardingApplicationDocumentRecordSchema,
  OnboardingApplicationRecordSchema,
  OnboardingApplicationVehicleRecordSchema,
  OnboardingDeviceRequestRecordSchema,
  OnboardingVerificationCodeRecordSchema,
} from '@auth/onboarding/infrastructure/persistence/onboarding-orm';
import {
  BillingInvoiceLineRecordSchema,
  BillingInvoiceRecordSchema,
} from '@auth/onboarding/infrastructure/persistence/billing-invoice-orm';
import {
  BillingQuotationLineRecordSchema,
  BillingQuotationRecordSchema,
} from '@auth/onboarding/infrastructure/persistence/billing-quotation-orm';

import {
  PermissionRemovalRecordSchema,
  TenantRoleRecordSchema,
} from './records/access.records';
import {
  DeviceMappingFileRecordSchema,
  IotSimRecordSchema,
  SimActivationBatchRecordSchema,
  SimProvisioningRequestRecordSchema,
  SystemDeviceModelRecordSchema,
} from './records/device.records';
import {
  AuthRoleRecord,
  AuthRoleRecordSchema,
  AuthSessionRecordSchema,
  AuthUserRecordSchema,
  InviteRecordSchema,
  PasswordResetRecordSchema,
  TenantSuspensionRecordSchema,
  TenantTerminationRecordSchema,
  TwoFactorEnrolmentRecordSchema,
} from './records/identity.records';
import {
  MailMessageRecordSchema,
  MailSyncStateRecordSchema,
  MailThreadRecordSchema,
  TenantMailCredentialRecordSchema,
} from './records/mail.records';
import {
  CommunicationRateRecordSchema,
  OrganisationUpgradeRequestRecordSchema,
  PlanEntitlementRecordSchema,
  SystemSubscriptionPlanRecordSchema,
  TenantStorageUsageRecordSchema,
  TenantUsageAllowanceRecordSchema,
} from './records/plan.records';
import {
  ActivityLogRecordSchema,
  AuthEventRecordSchema,
  AutoBlockRuleRecordSchema,
  BlockedIpRecordSchema,
  SecurityEventRecordSchema,
} from './records/security.records';
import {
  AiGovernanceRecordSchema,
  AiRequestLogRecordSchema,
  OrganizationSettingsRecordSchema,
  PlatformAlertSettingRecordSchema,
  SystemFeatureFlagRecordSchema,
  SystemSettingsRecordSchema,
} from './records/settings.records';
import {
  SupportMessageRecordSchema,
  SupportTicketAttachmentRecordSchema,
  SupportTicketCsatRecordSchema,
  SupportTicketRecordSchema,
} from './records/support.records';
import {
  SystemTenantOnboardingRecordSchema,
  TenantBusinessInfoRecordSchema,
  TenantKycDocumentRecordSchema,
} from './records/tenant-onboarding.records';
import {
  AutoTopUpSettingsRecordSchema,
  BundleAllocationRecordSchema,
  BundleCarrierRecordSchema,
  BundleCatalogRecordSchema,
  BundleTransactionRecordSchema,
  SpendingLimitSettingsRecordSchema,
  TelecomMasterEventRecordSchema,
  TelecomMasterRequestRecordSchema,
  TenantWalletRecordSchema,
  WalletLedgerEntryRecordSchema,
  WalletTopUpRecordSchema,
} from './records/wallet.records';

export * from './records/access.records';
export * from './records/device.records';
export * from './records/identity.records';
export * from './records/mail.records';
export * from './records/plan.records';
export * from './records/security.records';
export * from './records/settings.records';
export * from './records/support.records';
export * from './records/tenant-onboarding.records';
export * from './records/wallet.records';

export type DbConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  dbName: string;
  ssl?: boolean;
  poolMin?: number;
  poolMax?: number;
  poolAcquireTimeoutMs?: number;
};

let ormPromise: Promise<MikroORM> | null = null;

async function hasColumn(orm: MikroORM, tableName: string, columnName: string) {
  const connection = orm.em.getConnection();
  const rows = (await connection.execute(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${tableName}' AND column_name = '${columnName}'`,
  )) as Array<Record<string, unknown>>;
  return rows.length > 0;
}

async function backfillLegacyRoleColumns(orm: MikroORM) {
  const connection = orm.em.getConnection();

  if (
    (await hasColumn(orm, 'auth_users', 'roles')) &&
    (await hasColumn(orm, 'auth_users', 'role_id'))
  ) {
    const rows = (await connection.execute(
      'SELECT id, roles, role_id FROM auth_users',
    )) as Array<{
      id: string;
      roles: string | string[] | null;
      role_id: number | null;
    }>;

    for (const row of rows) {
      if (row.role_id || !row.roles) {
        continue;
      }
      const roles = Array.isArray(row.roles)
        ? row.roles
        : (JSON.parse(row.roles) as string[]);
      await connection.execute(
        `UPDATE auth_users SET role_id = ${roleToId(roles[0])} WHERE id = '${row.id}'`,
      );
    }
  }

  if (
    (await hasColumn(orm, 'auth_sessions', 'roles')) &&
    (await hasColumn(orm, 'auth_sessions', 'role_id'))
  ) {
    const rows = (await connection.execute(
      'SELECT refresh_token, roles, role_id FROM auth_sessions',
    )) as Array<{
      refresh_token: string;
      roles: string | string[] | null;
      role_id: number | null;
    }>;

    for (const row of rows) {
      if (row.role_id || !row.roles) {
        continue;
      }
      const roles = Array.isArray(row.roles)
        ? row.roles
        : (JSON.parse(row.roles) as string[]);
      await connection.execute(
        `UPDATE auth_sessions SET role_id = ${roleToId(roles[0])} WHERE refresh_token = '${row.refresh_token}'`,
      );
    }
  }

  if (
    (await hasColumn(orm, 'auth_invites', 'role')) &&
    (await hasColumn(orm, 'auth_invites', 'role_id'))
  ) {
    const rows = (await connection.execute(
      'SELECT id, role, role_id FROM auth_invites',
    )) as Array<{ id: string; role: string | null; role_id: number | null }>;

    for (const row of rows) {
      if (row.role_id || !row.role) {
        continue;
      }
      await connection.execute(
        `UPDATE auth_invites SET role_id = ${roleToId(row.role)} WHERE id = '${row.id}'`,
      );
    }
  }
}

export async function getAuthOrm(cfg: DbConfig) {
  if (ormPromise) {
    return ormPromise;
  }

  ormPromise = retryDbConnect(() => initAuthOrm(cfg), { label: 'auth-orm' }).catch((error) => {
    ormPromise = null;
    throw error;
  });

  return ormPromise;
}

async function initAuthOrm(cfg: DbConfig) {
  const orm = await MikroORM.init({
    loggerFactory: slowQueryLogger("auth"),
    entities: [
      AuthRoleRecordSchema,
      OrganisationUpgradeRequestRecordSchema,
      TenantStorageUsageRecordSchema,
      PlanEntitlementRecordSchema,
      TenantUsageAllowanceRecordSchema,
      CommunicationRateRecordSchema,
      PlatformAlertSettingRecordSchema,
      TenantRoleRecordSchema,
      PermissionRemovalRecordSchema,
      MailThreadRecordSchema,
      MailMessageRecordSchema,
      MailSyncStateRecordSchema,
      TenantMailCredentialRecordSchema,
      AuthSessionRecordSchema,
      AuthUserRecordSchema,
      InviteRecordSchema,
      PasswordResetRecordSchema,
      OrganizationSettingsRecordSchema,
      SystemSettingsRecordSchema,
      AiGovernanceRecordSchema,
      TwoFactorEnrolmentRecordSchema,
      TenantTerminationRecordSchema,
      TenantSuspensionRecordSchema,
      AiRequestLogRecordSchema,
      ActivityLogRecordSchema,
      SystemTenantOnboardingRecordSchema,
      SystemDeviceModelRecordSchema,
      SystemSubscriptionPlanRecordSchema,
      SystemFeatureFlagRecordSchema,
      IotSimRecordSchema,
      SimProvisioningRequestRecordSchema,
      SimActivationBatchRecordSchema,
      SupportTicketRecordSchema,
      SupportMessageRecordSchema,
      SupportTicketAttachmentRecordSchema,
      SupportTicketCsatRecordSchema,
      AuthEventRecordSchema,
      BlockedIpRecordSchema,
      AutoBlockRuleRecordSchema,
      SecurityEventRecordSchema,
      TenantBusinessInfoRecordSchema,
      TenantKycDocumentRecordSchema,
      OnboardingApplicationRecordSchema,
      OnboardingIdentityClaimRecordSchema,
      OnboardingVerificationResultRecordSchema,
      OnboardingPaymentRecordSchema,
      InstallerRecordSchema,
      InstallationOrderRecordSchema,
      InstallationDeviceAssignmentRecordSchema,
      InstallationChecklistTickRecordSchema,
      InstallationEvidenceRecordSchema,
      InstallationOfferRejectionRecordSchema,
      InstallationFeedbackRecordSchema,
      InstallerNotificationRecordSchema,
      IndemnityTemplateRecordSchema,
      IndemnitySignatureRecordSchema,
      M2mLicensePlanRecordSchema,
      BillingPriceChangeRecordSchema,
      BillingSettingRecordSchema,
      BillingQuotationRecordSchema,
      BillingQuotationLineRecordSchema,
      BillingInvoiceRecordSchema,
      BillingInvoiceLineRecordSchema,
      OnboardingApplicationVehicleRecordSchema,
      OnboardingDeviceRequestRecordSchema,
      OnboardingApplicationDocumentRecordSchema,
      OnboardingVerificationCodeRecordSchema,
      BundleCarrierRecordSchema,
      BundleCatalogRecordSchema,
      TelecomMasterRequestRecordSchema,
      TelecomMasterEventRecordSchema,
      TenantWalletRecordSchema,
      WalletTopUpRecordSchema,
      WalletLedgerEntryRecordSchema,
      SpendingLimitSettingsRecordSchema,
      AutoTopUpSettingsRecordSchema,
      BundleAllocationRecordSchema,
      BundleTransactionRecordSchema,
      DeviceMappingFileRecordSchema,
    ],
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    dbName: cfg.dbName,
    driverOptions: { connection: { ssl: cfg.ssl ?? false } },
    pool: { min: cfg.poolMin ?? 2, max: cfg.poolMax ?? 10, acquireTimeoutMillis: cfg.poolAcquireTimeoutMs ?? 8000 },
    schema: 'public',
    migrations: {
      path:
        process.env.NODE_ENV === 'production'
          ? 'dist/apps/auth/src/migrations'
          : 'apps/auth/src/migrations',
      tableName: 'mikro_migrations_auth',
      safe: true,
      glob: '!(*.d).{js,ts}',
    },
  });

  try {
    await prepareAuthSchema(orm);
    return orm;
  } catch (error) {
    await orm.close().catch(() => undefined);
    throw error;
  }
}

async function prepareAuthSchema(orm: MikroORM) {
  await runMigrationsExclusively(orm);
  const em = orm.em.fork();
  for (const role of ROLE_SEED_ROWS) {
    await em.upsert(AuthRoleRecord, role);
  }
  await backfillLegacyRoleColumns(orm);
}
