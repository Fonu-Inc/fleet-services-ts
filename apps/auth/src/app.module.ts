import { InstallationVerificationSweep } from "./contexts/installation/infrastructure/scheduling/installation-verification.sweep";
import { ManufacturerStockImportController } from './manufacturer-stock-import.controller';
import { DeviceStockWaitlistController } from './device-stock-waitlist.controller';
import { TenantVehiclePapersController } from './tenant-vehicle-papers.controller';
import { TenantVehicleReader, TenantVehiclePapersService } from './tenant-vehicle-papers.service';
import { type MiddlewareConsumer, type NestModule, Module } from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost } from '@nestjs/core';
import { SentryExceptionFilter, systemErrorAlerts } from '@shared/observability';
import { CryptoModule } from "@shared/crypto";
import { ConfigModule, AppConfigService } from '@shared/config';
import { AppCheckVerifier } from '@shared/identity';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { IdempotencyGuard, REDIS_CLIENT, RedisClientProvider } from '@shared/rbac';
import { CheckEmailAvailabilityUseCase } from './contexts/onboarding/email-availability/check-email-availability.use-case';
import {
  ListPickupLocationsUseCase,
  SetApplicationFulfilmentUseCase,
} from './contexts/onboarding/application/use-cases/application-fulfilment.use-cases';
import { PICKUP_LOCATION_REPOSITORY, type PickupLocationRepository } from './contexts/onboarding/domain/pickup-location.repository';
import { InMemoryPickupLocationRepository } from './contexts/onboarding/infrastructure/persistence/in-memory-pickup-location.repository';
import { MikroPickupLocationRepository } from './contexts/onboarding/infrastructure/persistence/mikro-pickup-location.repository';
import { ContactController, SubmitContactEnquiryUseCase } from './contact-enquiry';
import { EMAIL_BITSET } from './contexts/onboarding/email-availability/email-bitset';
import { EmailBloomService } from './contexts/onboarding/email-availability/email-bloom.service';
import { RedisEmailBitset, type BitRedis } from './contexts/onboarding/email-availability/redis-email-bitset';
import { MikroTakenEmailSource, TAKEN_EMAIL_SOURCE } from './contexts/onboarding/email-availability/taken-email-source';
import { EVENT_BUS, EventBusModule, type EventBus } from '@shared/eventbus';
import { MetricsModule } from '@shared/metrics';
import { ReadinessController } from './readiness.controller';
import { FileLinksController } from './file-links.controller';
import { EncryptedDocumentStore } from './encrypted-document-store';
import { DocumentEncryptionBackfillService } from './document-encryption-backfill.service';
import { LoggerModule } from '@shared/logger';
import { MailerModule } from '@shared/mailer';
import { ObjectStorageModule } from '@shared/object-storage';
import {
  ChangeRoleUseCase,
  ChangeSystemPasswordUseCase,
  AUTH_HEALTH_CHECK,
  AUTH_NOTIFIER,
  CreateSystemAdminUseCase,
  GetDispatcherPreferencesUseCase,
  GetHealthUseCase,
  GetNotificationPreferencesUseCase,
  GetOrganizationSettingsUseCase,
  GetProfileUseCase,
  ListSystemAdminsUseCase,
  ListOrganizationUsersUseCase,
  DbIdentityProvider,
  UserTokenService,
  ForgotPasswordUseCase,
  ResendVerificationUseCase,
  GetMeUseCase,
  ID_GENERATOR,
  IDENTITY_PROVIDER,
  InMemoryInviteRepository,
  InMemoryPasswordResetStore,
  InMemorySessionStore,
  InMemoryUserRepository,
  INVITE_REPOSITORY,
  InviteUserUseCase,
  LoginUseCase,
  LogoutUseCase,
  InMemoryOrganizationSettingsRepository,
  MikroInviteRepository,
  MikroOrganizationSettingsRepository,
  MikroPasswordResetStore,
  MikroSessionStore,
  MikroUserRepository,
  ORGANIZATION_SETTINGS_REPOSITORY,
  PASSWORD_RESET_STORE,
  PASSWORD_HASHER,
  RefreshUseCase,
  RegisterInvitedUseCase,
  RemoveOrganizationUserUseCase,
  RevokePendingInviteUseCase,
  UpdatePendingInviteUseCase,
  ChangePasswordUseCase,
  ResendPendingInviteUseCase,
  ResetPasswordUseCase,
  SESSION_STORE,
  ScryptPasswordHasher,
  TOKEN_SERVICE,
  UuidIdGenerator,
  USER_REPOSITORY,
  ValidateInviteUseCase,
  VerifyResetUseCase,
  UpdateDispatcherPreferencesUseCase,
  UpdateNotificationPreferencesUseCase,
  UpdateOrganizationUserStatusUseCase,
  UpdateSystemAdminStatusUseCase,
  DeleteSystemAdminUseCase,
  UpdateOrganizationUserUseCase,
  UpdateOrganizationSettingsUseCase,
  UpdateProfileUseCase,
  VerifyEmailUseCase,
  CompleteProfileUseCase,
  MailerAuthNotifier,
  AuthPersistenceHealthCheck,
} from './contexts/auth/session';
import { AuthController } from './auth.controller';
import { AuthAccountController } from './auth-account.controller';
import { AuthActivityController } from './auth-activity.controller';
import { AppVersionController } from './app-version.controller';
import { ProfileController } from './profile.controller';
import { OrganizationController } from './organization.controller';
import { SystemController } from './system.controller';
import { SystemAdminsController } from './system-admins.controller';
import { SystemActivityController } from './system-activity.controller';
import { SystemSubscriptionPlansController } from './system-subscription-plans.controller';
import { SystemFeatureFlagsController } from './system-feature-flags.controller';
import { SystemReferenceDataController } from './system-reference-data.controller';
import { SystemTenantsController } from './system-tenants.controller';
import { SystemTenantAccountController } from './system-tenant-account.controller';
import { SystemTenantRecordsController } from './system-tenant-records.controller';
import { SystemTenantTerminationController } from './system-tenant-termination.controller';
import { SystemTelecomMasterController } from './system-telecom-master.controller';
import { SystemDevicesController } from './system-devices.controller';
import { SystemDeviceCatalogController } from './system-device-catalog.controller';
import { SystemDeviceActionsController } from './system-device-actions.controller';
import { SystemSimsController } from './system-sims.controller';
import { SystemSimRequestsController } from './system-sim-requests.controller';
import { SystemSimBatchesController } from './system-sim-batches.controller';
import { SystemSimManagementController } from './system-sim-management.controller';
import { SystemSupportController } from './system-support.controller';
import { SystemDeviceSetupController } from './system-device-setup.controller';
import { SystemSupportTicketsController } from './system-support-tickets.controller';
import { SupportTicketsController } from './support-tickets.controller';
import { SystemBillingController } from './system-billing.controller';
import { SystemBillingPricingController } from './system-billing-pricing.controller';
import { SystemBillingQuotationsController } from './system-billing-quotations.controller';
import { InvoiceSeriesQuotationNumbers } from './quotation-number.allocator';
import { InvoiceSeriesInvoiceNumbers } from './invoice-number.allocator';
import { SystemBillingInvoicesController } from './system-billing-invoices.controller';
import { SystemBillingEnforcementController } from './system-billing-enforcement.controller';
import { TenantBillingController } from './tenant-billing.controller';
import { GetTenantBillingContactUseCase } from '@auth/onboarding/application/use-cases/billing/tenant-billing-contact.use-case';
import { TenantSubscriptionController } from './tenant-subscription.controller';
import {
  InMemorySubscriptionLifecycleRepository,
  MikroSubscriptionLifecycleRepository,
  SUBSCRIPTION_LIFECYCLE_REPOSITORY,
} from './subscription-lifecycle.repository';
import { SubscriptionLifecycleService } from './subscription-lifecycle.service';
import { SubscriptionNoticeService } from './subscription-notice.service';
import { StorageUsageController } from './storage-usage.controller';
import { FleetStorageClient } from './fleet-storage.client';
import { TenantAuditLogController } from './tenant-audit-log.controller';
import { TenantAuditLogUseCases } from './tenant-audit-log.use-cases';
import {
  GetTenantPaymentUseCase,
  GetTenantQuotationUseCase,
  ListTenantPaymentsUseCase,
  ListTenantQuotationsUseCase,
} from '@auth/onboarding/application/use-cases/billing/tenant-document-queries.use-cases';
import {
  GetTenantBillingOverviewUseCase,
  ListTenantBillingActivityUseCase,
} from '@auth/onboarding/application/use-cases/billing/tenant-billing-overview.use-cases';
import { GetTenantSubscriptionActivityUseCase } from '@auth/onboarding/application/use-cases/billing/tenant-subscription-activity.use-case';
import { RenewalSweepService } from './renewal-sweep.service';
import { BundleExpirySweepService } from './bundle-expiry-sweep.service';
import { CarrierUsageSyncService } from './carrier-usage-sync.service';
import { EmailDigestService } from './email-digest.service';
import { DeviceRequestReceiptsService } from './device-request-receipts.service';
import { CARRIER_USAGE_FEEDS } from './carrier-usage-feed';
import { RecordBundleUsageUseCase } from './record-bundle-usage.use-case';
import { RenewalAudit } from './renewal-audit';
import { KycModule } from '@auth/kyc';
import { simsProviders } from '@auth/sims/sims.module';
import { deviceStockProviders } from '@auth/device-stock/device-stock.module';
import { deviceOrderProviders } from './contexts/device-orders/device-orders.module';
import { DeviceOrdersController } from './device-orders.controller';
import { devicePartnerProviders } from '@auth/device-partner/device-partner.module';
import { SystemDevicePartnersController } from './system-device-partners.controller';
import { PartnerPortalController } from './partner-portal.controller';
import { PartnerAccountController, PartnerSupportController } from './partner-account.controller';
import { InstallerKycController } from './installer-kyc.controller';
import { fleetSyncProviders } from '@auth/fleet-sync/fleet-sync.module';
import { deviceCatalogProviders } from '@auth/device-catalog/device-catalog.module';
import { RenewalInvoiceService } from '@auth/onboarding/application/services/renewal-invoice.service';
import { ApplicationDeviceAllocationService } from '@auth/onboarding/application/services/application-device-allocation.service';
import { ApplicationDeviceAllocationLedger } from '@auth/onboarding/infrastructure/persistence/application-device-allocation.ledger';
import { FLEET_DEVICE_COUNTS } from '@auth/onboarding/domain/ports/fleet-device-counts.port';
import { HttpFleetDeviceCountsAdapter } from '@auth/onboarding/infrastructure/fleet/http-fleet-device-counts.adapter';
import { DeviceAllocationSweepService } from '@auth/onboarding/infrastructure/sweeps/device-allocation-sweep.service';
import { SettleRenewalPaymentUseCase } from '@auth/onboarding/application/settle-renewal-payment.use-case';
import {
  GetTenantInvoiceUseCase,
  GetTenantLicenceUseCase,
  ListTenantInvoicesUseCase,
} from '@auth/onboarding/application/use-cases/billing/tenant-billing.use-cases';
import {
  PayRenewalByCardUseCase,
  PayRenewalFromWalletUseCase,
} from '@auth/onboarding/application/use-cases/billing/pay-renewal.use-cases';
import {
  LICENCE_PERIOD_REPOSITORY,
  RENEWAL_FACTS_READER,
} from '@auth/onboarding/domain/licence-period.repository';
import { InMemoryLicencePeriodRepository, InMemoryRenewalFactsReader } from '@auth/onboarding/infrastructure/persistence/in-memory-licence-period.repository';
import { MikroLicencePeriodRepository } from '@auth/onboarding/infrastructure/persistence/mikro-licence-period.repository';
import { MikroRenewalFactsReader } from '@auth/onboarding/infrastructure/persistence/mikro-renewal-facts.reader';
import { SuspensionsController } from './suspensions.controller';
import { IngestLicenceReader } from './ingest-licence.reader';
import { TenantSuspensionService } from './tenant-suspension.service';
import { EnforcementPlanService } from './enforcement-plan.service';
import { EnforcementAudit } from './enforcement-audit';
import { EnforcementNoticeService } from './enforcement-notice.service';
import { EnforcementRestoreService } from './enforcement-restore.service';
import { EnforcementSweepService } from './enforcement-sweep.service';
import { ARREARS_REPOSITORY, MikroArrearsRepository } from './arrears.repository';
import {
  ENFORCEMENT_NOTICE_REPOSITORY,
  MikroEnforcementNoticeRepository,
} from './enforcement-notice.repository';
import {
  ENFORCEMENT_RUN_REPOSITORY,
  MikroEnforcementRunRepository,
} from './enforcement-run.repository';
import {
  InMemoryArrearsRepository,
  InMemoryEnforcementNoticeRepository,
  InMemoryEnforcementRunRepository,
} from './in-memory-enforcement-automation.repositories';
import { ENFORCEMENT_NOTIFIER } from './contexts/onboarding/domain/ports/enforcement-notifier.port';
import { MailerEnforcementNotifier } from './contexts/onboarding/infrastructure/notifications/mailer-enforcement.notifier';
import { ENFORCEMENT_SETTINGS_REPOSITORY } from './enforcement-settings.repository';
import { MikroEnforcementSettingsRepository } from './mikro-enforcement-settings.repository';
import {
  ENFORCEMENT_QUERIES_REPOSITORY,
  MikroEnforcementQueriesRepository,
} from './enforcement-queries.repository';
import {
  InMemoryEnforcementQueriesRepository,
  InMemoryEnforcementSettingsRepository,
} from './in-memory-enforcement.repositories';
import { GetEnforcementSettingsUseCase } from '@auth/onboarding/application/use-cases/billing/get-enforcement-settings.use-case';
import { UpdateEnforcementSettingsUseCase } from '@auth/onboarding/application/use-cases/billing/update-enforcement-settings.use-case';
import { ListEnforcementUseCase } from '@auth/onboarding/application/use-cases/billing/list-enforcement.use-case';
import { PreviewEnforcementUseCase } from '@auth/onboarding/application/use-cases/billing/preview-enforcement.use-case';
import { ActivityLogBillingAudit, BillingActorResolver } from './billing-actor';
import { SystemKycController } from './system-kyc.controller';
import {
  ApproveKycDocumentUseCase,
  ListKycReviewQueueUseCase,
  RejectKycDocumentUseCase,
} from './review-kyc-document.use-cases';
import { OnboardingController } from './onboarding.controller';
import { TenantSimsController } from './tenant-sims.controller';
import { DataBundlesController } from './data-bundles.controller';
import { CommunicationsWalletController } from './communications-wallet.controller';
import { CommunicationsEstimateController } from './communications-estimate.controller';
import { EstimateUsageUseCase } from './estimate-usage.use-case';
import { GetCommunicationsRatesUseCase } from './get-communications-rates.use-case';
import {
  GetCommunicationsSpendBreakdownUseCase,
  GetCommunicationsSpendTrendUseCase,
} from './get-communications-spend-analytics.use-case';
import { ActivityLogListener } from './activity-log.listener';
import { PlatformUsageListener } from './platform-usage.listener';
import { PlatformUsageAdminUseCases } from './platform-usage-admin.use-cases';
import { SystemPlatformUsageController } from './system-platform-usage.controller';
import { InternalUsageEventsController } from './internal-usage-events.controller';
import { PlatformUsageModule } from './contexts/platform-usage';
import { ComplianceReminderListener } from './compliance-reminder.listener';
import { ACTIVITY_LOG_REPOSITORY } from './activity-log.repository';
import {
  INSTALLATION_ORDER_REPOSITORY,
  INSTALLER_REPOSITORY,
  InMemoryInstallationOrderRepository,
  InMemoryInstallerRepository,
  InstallerAccountsAdapter,
  InstallerAssignmentService,
  InstallerDeviceScopeUseCase,
  InstallerJobsUseCases,
  InstallerLoginUseCase,
  InstallerProfileUseCases,
  InstallerJobActionsUseCases,
  InstallerJobRouteUseCase,
  ROAD_ROUTER,
  ValhallaRoadRouter,
  RejectJobOfferUseCase,
  InstallerJobRecordsUseCases,
  InstallationSweepScheduler,
  INSTALLATION_FLEET,
  INSTALLATION_COMPLETION,
  InMemoryInstallationCompletion,
  MikroInstallationCompletion,
  INSTALLATION_EVIDENCE_STORAGE,
  FleetInstallationAdapter,
  ObjectStorageInstallationEvidence,
  INSTALLATION_JOB_READER,
  INSTALLER_PHOTO_STORAGE,
  InMemoryInstallationJobReader,
  IssueSetupLinkUseCase,
  JOB_DEVICE_LOOKUP,
  FleetJobDeviceLookup,
  JOB_DEVICE_GUIDES,
  SqlJobDeviceGuides,
  DEVICE_COMMAND_LOG,
  DEVICE_LINK,
  SqlDeviceCommandLog,
  FleetDeviceLink,
  DeviceCheckUseCases,
  InstallerDeviceCommandsUseCases,
  AdminDeviceCommandsUseCases,
  AdminTrackerPortsUseCases,
  TrackerPortsService,
  TRACKER_PORT_STORE,
  TRACKER_CONNECTION_STORE,
  TrackerConnectionsService,
  ChecklistAutoTicker,
  ServerDetailsAlert,
  ModelSetupValuesService,
  SqlModelSetupValuesStore,
  SqlTrackerConnectionStore,
  InstallationFollowUpSweep,
  SqlTrackerPortStore,
  ManageInstallationOrdersUseCases,
  ManageInstallersUseCases,
  MikroInstallationJobReader,
  ObjectStorageInstallerPhotos,
  SweepInstallationOrdersUseCase,
  MikroInstallationOrderRepository,
  MikroInstallerRepository,
  ConfirmInstallationUseCase,
  CancelInstallationUseCase,
  CONNECTIVITY_VERIFICATION,
  FleetConnectivityVerification,
  GetInstallationStatusUseCase,
  SubmitInstallationFeedbackUseCase,
  ScheduleInstallationUseCase,
  AdminJobChangesUseCases,
  InstallerSupportUseCases,
  InstallerTicketContextService,
  ReportJobIssueUseCase,
  JOB_ISSUE_RECORDER,
  InMemoryJobIssueRecorder,
  MikroJobIssueRecorder,
  JOB_HISTORY,
  InMemoryJobHistory,
  MikroJobHistory,
  INSTALLER_TICKET_FILES,
  ObjectStorageInstallerTicketFiles,
  INSTALLER_NOTIFICATION_REPOSITORY,
  InMemoryInstallerNotificationRepository,
  MikroInstallerNotificationRepository,
  InstallerNotifier,
  InstallerNotificationsUseCases,
  NotifyDeviceVerificationUseCase,
  NotifyCustomerDeviceLiveUseCase,
  DeviceVerificationListener,
  ChangeInstallerPasswordUseCase,
  InstallerPreferencesUseCases,
} from '@auth/installation';
import { InstallationController } from './installation.controller';
import { InstallerSupportController } from './installer-support.controller';
import { InstallerAuthController } from './installer-auth.controller';
import { SystemInstallersController } from './system-installers.controller';
import { InstallerPortalController } from './installer-portal.controller';
import { InstallerJobWorkController } from './installer-job-work.controller';
import { InstallerDeviceRequestsController } from './installer-device-requests.controller';
import { InstallerNotificationsController } from './installer-notifications.controller';
import { InstallerSettingsController } from './installer-settings.controller';
import { InstallerPasskeysController } from './installer-passkeys.controller';
import { InternalInstallersController } from './internal-installers.controller';
import { InternalNotificationRecipientsController } from './internal-notification-recipients.controller';
import { InternalDeviceInsightsController } from './internal-device-insights.controller';
import { InternalTenantContactController } from './internal-tenant-contact.controller';
import { InternalOnboardingGateController } from './internal-onboarding-gate.controller';
import { OnboardingGate, OnboardingSettledGuard } from './onboarding-gate';
import { SystemInstallationOrdersController } from './system-installation-orders.controller';
import { SystemTrackerPortsController } from './system-tracker-ports.controller';
import { InternalTrackerPortsController } from './internal-tracker-ports.controller';
import { SystemTrackerConnectionsController } from './system-tracker-connections.controller';
import { SystemDeviceModelsController } from './system-device-models.controller';
import { INSTALLER_ACCOUNTS } from './contexts/auth/session';
import { ActivityLogService } from './activity-log.service';
import { SystemAiController } from './system-ai.controller';
import { SystemAuditController } from './system-audit.controller';
import {
  GetMySupportSummaryUseCase,
  GetSupportOptionsUseCase,
} from './contexts/support/application/use-cases/my-support.use-cases';
import {
  ExportMySupportTicketsUseCase,
  PreviewTicketContextUseCase,
} from './contexts/support/application/use-cases/my-support-export.use-cases';
import { TerminateSystemTenantUseCase } from './terminate-system-tenant.use-case';
import { TENANT_ASSET_STORE, defaultTenantAssetStore } from './tenant-asset-store';
import {
  GetTenantAuditLogUseCase,
  GetTenantDocumentsUseCase,
  GetTenantResourceUseCase,
} from './system-tenant-detail.use-cases';
import { TENANT_SUSPENSION_REPOSITORY } from './tenant-suspension.repository';
import {
  InMemorySupportPartnerAssignmentRepository,
  MikroSupportPartnerAssignmentRepository,
  SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY,
} from './support-partner-assignment.repository';
import { BackOfficeScope } from './back-office-scope';
import { SupportPartnerTicketHandover } from './contexts/support/application/services/support-partner-ticket-handover.service';
import { SupportPartnersUseCases } from './support-partners.use-cases';
import {
  AddStaffTicketAttachmentUseCase,
  RaiseStaffSupportTicketUseCase,
  SupportTicketAccess,
} from './contexts/support/application/use-cases/staff-support-tickets.use-cases';
import { SystemSupportPartnersController } from './system-support-partners.controller';
import {
  InMemoryTenantSuspensionRepository,
  MikroTenantSuspensionRepository,
} from './mikro-tenant-suspension.repository';
import { TENANT_TERMINATION_REPOSITORY } from './tenant-termination.repository';
import {
  InMemoryTenantTerminationRepository,
  MikroTenantTerminationRepository,
} from './mikro-tenant-termination.repository';
import { RequestContextMiddleware } from './request-context.middleware';
import { TENANT_NAME_READER } from './tenant-name-reader.port';
import { MikroTenantNameReader, NoopTenantNameReader } from './mikro-tenant-name-reader';
import {
  GetAuditFilterOptionsUseCase,
  ListAuditLogUseCase,
  VerifyAuditChainsUseCase,
} from './audit-log.use-cases';
import { TwoFactorController } from './two-factor.controller';
import { PinController } from './pin.controller';
import { InMemoryPinRepository, MikroPinRepository, PIN_REPOSITORY } from './pin.repository';
import { PinLogin } from './pin-login.use-case';
import { InMemoryPasskeyRepository, MikroPasskeyRepository, PASSKEY_REPOSITORY } from './passkey.repository';
import { PasskeyUseCases } from './passkeys.use-cases';
import { PinUseCases } from './pin.use-cases';
import { TWO_FACTOR_REPOSITORY } from './two-factor.repository';
import {
  InMemoryTwoFactorRepository,
  MikroTwoFactorRepository,
} from './mikro-two-factor.repository';
import {
  BeginTwoFactorEnrolmentUseCase,
  ConfirmTwoFactorEnrolmentUseCase,
  DisableTwoFactorUseCase,
  GetTwoFactorStatusUseCase,
} from './two-factor.use-cases';
import { SystemSessionPolicyAdapter } from './system-session-policy.adapter';
import { SESSION_POLICY_READER } from './contexts/auth/session/domain/ports/session-policy.port';
import { REGISTRATION_POLICY } from './contexts/onboarding/domain/ports/registration-policy.port';
import { AiGatewayService } from './ai-gateway.service';
import { AI_GOVERNANCE_REPOSITORY } from './ai-governance.repository';
import { AI_REQUEST_LOG_REPOSITORY } from './ai-request-log.repository';
import {
  InMemoryAiGovernanceRepository,
  MikroAiGovernanceRepository,
} from './mikro-ai-governance.repository';
import { MikroAiRequestLogRepository } from './mikro-ai-request-log.repository';
import { InMemoryAiRequestLogRepository } from './in-memory-ai-request-log.repository';
import {
  GetAiGovernanceUseCase,
  GetAiUsageUseCase,
  ListAiRequestsUseCase,
  UpdateAiGovernanceUseCase,
} from './ai-governance.use-cases';
import { CreateSystemTenantUseCase } from './create-system-tenant.use-case';
import { DeleteSystemTenantUseCase } from './delete-system-tenant.use-case';
import { SUBSCRIPTION_PLAN_REPOSITORY } from './subscription-plan.repository';
import { InMemorySubscriptionPlanRepository } from './in-memory-subscription-plan.repository';
import { MikroSubscriptionPlanRepository } from './mikro-subscription-plan.repository';
import { SubscriptionPlansBootstrapService } from './subscription-plans-bootstrap.service';
import { CheckTenantSeatLimitUseCase } from './check-tenant-seat-limit.use-case';
import { SIM_REPOSITORY } from '@auth/sims/domain/sim.repository';
import { InstalledSimRegistrar } from '@auth/sims/application/services/installed-sim.registrar';
import { AUTH_EVENT_REPOSITORY } from './auth-event.repository';
import { InMemoryAuthEventRepository } from './in-memory-auth-event.repository';
import { MikroAuthEventRepository } from './mikro-auth-event.repository';
import { BLOCKED_IP_REPOSITORY } from './blocked-ip.repository';
import { InMemoryBlockedIpRepository } from './in-memory-blocked-ip.repository';
import { MikroBlockedIpRepository } from './mikro-blocked-ip.repository';
import { AUTO_BLOCK_RULE_REPOSITORY } from './auto-block-rule.repository';
import { InMemoryAutoBlockRuleRepository } from './in-memory-auto-block-rule.repository';
import { MikroAutoBlockRuleRepository } from './mikro-auto-block-rule.repository';
import { SECURITY_EVENT_REPOSITORY } from './security-event.repository';
import { InMemorySecurityEventRepository } from './in-memory-security-event.repository';
import { MikroSecurityEventRepository } from './mikro-security-event.repository';
import { RecordAuthEventUseCase } from './record-auth-event.use-case';
import { IpBlockGuard } from './ip-block.guard';
import { ListSystemAuthEventsUseCase, ListSystemFailedLoginsUseCase } from './list-system-auth-events.use-case';
import { ListAutoBlockRulesUseCase, UpdateAutoBlockRuleUseCase } from './auto-block-rule.use-cases';
import { ListSecurityEventsUseCase } from './list-security-events.use-case';
import { GetSecurityOverviewUseCase } from './get-security-overview.use-case';
import { SystemSecurityController } from './system-security.controller';
import { SUPPORT_TICKET_REPOSITORY } from './contexts/support/domain/support-ticket.repository';
import { SUPPORT_MESSAGE_REPOSITORY } from './contexts/support/domain/support-message.repository';
import { SUPPORT_TICKET_ATTACHMENT_REPOSITORY } from './contexts/support/domain/support-ticket-attachment.repository';
import { TICKET_FILE_SCANNER, UnscannedTicketFileScanner } from './contexts/support/domain/ports/ticket-file-scanner.port';
import { SupportTicketNotifierService } from './contexts/support/application/services/support-ticket-notifier.service';
import { SUPPORT_TICKET_CSAT_REPOSITORY } from './contexts/support/domain/support-ticket-csat.repository';
import { InMemorySupportTicketCsatRepository } from './contexts/support/infrastructure/persistence/in-memory-support-ticket-csat.repository';
import { MikroSupportTicketCsatRepository } from './contexts/support/infrastructure/persistence/mikro-support-ticket-csat.repository';
import { MyTicketCsatUseCases } from './contexts/support/application/use-cases/my-support-ticket-csat.use-cases';
import { GetMyTicketAttachmentLinkUseCase } from './contexts/support/application/use-cases/get-my-ticket-attachment-link.use-case';
import { TicketAttachmentUploaderService } from './contexts/support/application/services/ticket-attachment-uploader.service';
import { CreateSupportTicketUseCase } from './contexts/support/application/use-cases/create-support-ticket.use-case';
import { ListMySupportTicketsUseCase } from './contexts/support/application/use-cases/list-my-support-tickets.use-case';
import { GetMySupportTicketUseCase } from './contexts/support/application/use-cases/get-my-support-ticket.use-case';
import { AddMyTicketAttachmentUseCase } from './contexts/support/application/use-cases/add-my-ticket-attachment.use-case';
import {
  CloseMySupportTicketUseCase,
  ReopenMySupportTicketUseCase,
  ReplyToMySupportTicketUseCase,
} from './contexts/support/application/use-cases/support-ticket-lifecycle.use-cases';
import { ExportSystemDeviceInventoryUseCase } from './export-system-device-inventory.use-case';
import { ExportSystemTenantsUseCase } from './export-system-tenants.use-case';
import { GetActivityLogUseCase } from './get-activity-log.use-case';
import { GetTenantStatusUseCase } from './get-tenant-status.use-case';
import { FirstPaymentReader } from './first-payment.reader';
import {
  PAYMENT_GATEWAY,
  PAYMENT_GATEWAYS,
  PaymentGatewayRegistry,
  PaystackGateway,
} from './contexts/payments';
import { MailCredentialsController } from './mail-credentials.controller';
import { MailboxController } from './mailbox.controller';
import { AdminMailboxController, AdminMailCredentialsController } from './admin-mailbox.controllers';
import { PlatformAlertsController } from './platform-alerts.controller';
import { AdminNotificationsController, InternalAdminNotificationsController } from './admin-notifications.controller';
import { AdminNotificationsUseCases, SendTestAlertUseCase } from './admin-notifications.use-cases';
import { ADMIN_NOTIFICATION_REPOSITORY, type AdminNotificationRepository } from './admin-notification.repository';
import { InMemoryAdminNotificationRepository } from './in-memory-admin-notification.repository';
import { MikroAdminNotificationRepository } from './mikro-admin-notification.repository';
import { CommunicationRatesController } from './communication-rates.controller';
import { InternalDeviceCatalogController } from './internal-device-catalog.controller';
import { InternalDeviceStockController } from './internal-device-stock.controller';
import { InternalBundleCatalogController } from './internal-bundle-catalog.controller';
import { PlatformWalletsController } from './platform-wallets.controller';
import { PlatformIntegrationCredentialsController } from './platform-integration-credentials.controller';
import { LowBalanceNotifierService } from './low-balance-notifier.service';
import {
  ListCrossTenantLedgerUseCase,
  ListTenantWalletsUseCase,
  PlatformTopUpWalletUseCase,
  UpdateWalletCreditSettingsUseCase,
} from './platform-wallet.use-cases';
import { InternalUsageController } from './internal-usage.controller';
import { CommunicationRateService } from './communication-rate.service';
import { ChargeUsageUseCase } from './charge-usage.use-case';
import { EntitlementService } from './entitlement.service';
import { StorageQuotaService } from './storage-quota.service';
import { OrganisationUpgradesController } from './organisation-upgrades.controller';
import {
  RequestOrganisationUpgradeUseCase,
  ReviewOrganisationUpgradeUseCase,
} from './organisation-upgrade.use-cases';
import {
  ORGANISATION_UPGRADE_REPOSITORY,
  type OrganisationUpgradeRepository,
} from './organisation-upgrade.repository';
import { InMemoryOrganisationUpgradeRepository } from './in-memory-organisation-upgrade.repository';
import { MikroOrganisationUpgradeRepository } from './mikro-organisation-upgrade.repository';
import { FleetFactsService } from './fleet-facts.service';
import { TENANT_FIELD_ACTIVITY_READER } from './contexts/onboarding/domain/tenant-field-activity.reader';
import { InMemoryTenantFieldActivityReader } from './contexts/onboarding/infrastructure/persistence/in-memory-tenant-field-activity.reader';
import { MikroTenantFieldActivityReader } from './contexts/onboarding/infrastructure/persistence/mikro-tenant-field-activity.reader';
import { PlatformAlertPublisher } from './platform-alert.publisher';
import { TenantNotificationPublisher } from './tenant-notification.publisher';
import { StorageReconciliationService } from './storage-reconciliation.service';
import {
  STORAGE_USAGE_REPOSITORY,
  type StorageUsageRepository,
} from './storage-usage.repository';
import { InMemoryStorageUsageRepository } from './in-memory-storage-usage.repository';
import { MikroStorageUsageRepository } from './mikro-storage-usage.repository';
import { PlanEntitlementsBootstrapService } from './plan-entitlements-bootstrap.service';
import {
  PLAN_ENTITLEMENTS_REPOSITORY,
  type PlanEntitlementsRepository,
} from './plan-entitlements.repository';
import { InMemoryPlanEntitlementsRepository } from './in-memory-plan-entitlements.repository';
import { MikroPlanEntitlementsRepository } from './mikro-plan-entitlements.repository';
import { UpdatePlanEntitlementsUseCase } from './update-plan-entitlements.use-case';
import {
  COMMUNICATION_RATES_REPOSITORY,
  type CommunicationRatesRepository,
} from './communication-rates.repository';
import { InMemoryCommunicationRatesRepository } from './in-memory-communication-rates.repository';
import { MikroCommunicationRatesRepository } from './mikro-communication-rates.repository';
import { PlatformAlertSettingsUseCase } from './platform-alert-settings.use-case';
import {
  PLATFORM_ALERT_SETTINGS_REPOSITORY,
  type PlatformAlertSettingsRepository,
} from './platform-alert-settings.repository';
import { InMemoryPlatformAlertSettingsRepository } from './in-memory-platform-alert-settings.repository';
import { MikroPlatformAlertSettingsRepository } from './mikro-platform-alert-settings.repository';
import {
  PLATFORM_INTEGRATION_CREDENTIALS_REPOSITORY,
  type PlatformIntegrationCredentialsRepository,
} from './platform-integration-credentials.repository';
import { InMemoryPlatformIntegrationCredentialsRepository } from './in-memory-platform-integration-credentials.repository';
import { MikroPlatformIntegrationCredentialsRepository } from './mikro-platform-integration-credentials.repository';
import { UpdatePlatformIntegrationCredentialsUseCase } from './update-platform-integration-credentials.use-case';
import { AiRouterService } from './ai-routing/ai-router.service';
import { ImapMailboxReader } from './contexts/mailbox/imap-mailbox.reader';
import { MAILBOX_READER } from './contexts/mailbox/mailbox-reader.port';
import { MAILBOX_FLAGS_WRITER } from './contexts/mailbox/mailbox-flags-writer.port';
import { UpdateMessageFlagsUseCase } from './contexts/mailbox/update-message-flags.use-case';
import { MAILBOX_SENDER } from './contexts/mailbox/mailbox-sender.port';
import { SmtpImapMailSender } from './contexts/mailbox/smtp-imap.mail-sender';
import {
  MAILBOX_REPOSITORY,
  type MailboxRepository,
} from './contexts/mailbox/mailbox.repository';
import { InMemoryMailboxRepository } from './contexts/mailbox/in-memory-mailbox.repository';
import { MikroMailboxRepository } from './contexts/mailbox/mikro-mailbox.repository';
import { SyncMailboxUseCase } from './contexts/mailbox/sync-mailbox.use-case';
import { SendMailUseCase } from './contexts/mailbox/send-mail.use-case';
import { ListMailboxUseCase } from './contexts/mailbox/list-mailbox.use-case';
import { DownloadAttachmentUseCase } from './contexts/mailbox/download-attachment.use-case';
import { MailboxSyncScheduler } from './contexts/mailbox/mailbox-sync.scheduler';
import { MailboxIdleSupervisor } from './contexts/mailbox/mailbox-idle.supervisor';
import { ImapMailboxWatcher } from './contexts/mailbox/imap-mailbox.watcher';
import { MAILBOX_WATCHER } from './contexts/mailbox/mailbox-watcher.port';
import {
  MAIL_CREDENTIALS_REPOSITORY,
  type MailCredentialsRepository,
} from './mail-credentials.repository';
import { InMemoryMailCredentialsRepository } from './in-memory-mail-credentials.repository';
import { MikroMailCredentialsRepository } from './mikro-mail-credentials.repository';
import { SaveMailCredentialsUseCase } from './save-mail-credentials.use-case';
import { GetMailCredentialsUseCase } from './get-mail-credentials.use-case';
import { DeleteMailCredentialsUseCase } from './delete-mail-credentials.use-case';
import { GetSystemDeviceSummaryUseCase } from './get-system-device-summary.use-case';
import { GetSystemDashboardUseCase } from './get-system-dashboard.use-case';
import { GetSystemSubscriptionPlansUseCase } from './get-system-subscription-plans.use-case';
import { UpdateSubscriptionPlanPriceUseCase } from './update-subscription-plan-price.use-case';
import { GetSystemActivityLogUseCase } from './get-system-activity-log.use-case';
import { GetSystemTenantsSummaryUseCase } from './get-system-tenants-summary.use-case';
import { GetSystemRevenueByMonthUseCase } from './get-system-revenue-by-month.use-case';
import { GetSystemDeviceManufacturersUseCase } from './get-system-device-manufacturers.use-case';
import { GetSystemDeviceMessageRateUseCase } from './get-system-device-message-rate.use-case';
import { GetSystemTenantGrowthUseCase } from './get-system-tenant-growth.use-case';
import { TENANT_GROWTH_REPOSITORY } from './tenant-growth.repository';
import { TENANT_QUOTA_OVERRIDES_REPOSITORY } from './tenant-quota-overrides.repository';
import { InMemoryTenantQuotaOverridesRepository } from './in-memory-tenant-quota-overrides.repository';
import { MikroTenantQuotaOverridesRepository } from './mikro-tenant-quota-overrides.repository';
import { UpdateTenantQuotasUseCase } from './update-tenant-quotas.use-case';
import { TENANT_DATA_EXPORT_REPOSITORY } from './tenant-data-export.repository';
import { InMemoryTenantDataExportRepository } from './in-memory-tenant-data-export.repository';
import { MikroTenantDataExportRepository } from './mikro-tenant-data-export.repository';
import {
  InMemoryTenantExportFileStore,
  ObjectStorageTenantExportFileStore,
  TENANT_EXPORT_FILE_STORE,
} from './tenant-export-file-store';
import { TenantExportBuilder } from './tenant-export-builder';
import {
  DownloadTenantExportUseCase,
  ListTenantExportsUseCase,
  RequestTenantExportUseCase,
} from './tenant-data-export.use-cases';
import { InMemoryTenantGrowthRepository } from './in-memory-tenant-growth.repository';
import { MikroTenantGrowthRepository } from './mikro-tenant-growth.repository';
import { GetSystemTenantUseCase } from './get-system-tenant.use-case';
import { GetSystemTenantOnboardingReferenceDataUseCase } from './get-system-tenant-onboarding-reference-data.use-case';
import { InMemoryActivityLogRepository } from './in-memory-activity-log.repository';
import { InMemoryTenantOnboardingRepository } from './in-memory-tenant-onboarding.repository';
import { InMemorySupportTicketRepository } from './contexts/support/infrastructure/persistence/in-memory-support-ticket.repository';
import { InMemorySupportTicketAttachmentRepository } from './contexts/support/infrastructure/persistence/in-memory-support-ticket-attachment.repository';
import { InMemorySupportMessageRepository } from './contexts/support/infrastructure/persistence/in-memory-support-message.repository';
import { InMemorySystemFeatureFlagRepository } from './in-memory-system-feature-flag.repository';
import { InMemorySystemSettingsRepository } from './in-memory-system-settings.repository';
import { ListSystemAdminInvitesUseCase } from './list-system-admin-invites.use-case';
import { ListMisplacedSystemAccountsUseCase } from './list-misplaced-system-accounts.use-case';
import { InternalCallerService } from './internal-caller.service';
import { AccessChangeNotifier, AccessResolver } from './access-resolver';
import { TenantOrganizationTypeReader } from './tenant-organization-type.reader';
import { AccessNotifyingUserRepository } from './access-notifying-user.repository';
import { CapabilitiesController, FeaturesController, InternalAccessController, PublicFeaturesController } from './access.controller';
import { FeatureFlagsService } from './feature-flags.service';
import { KycGate } from './kyc-gate';
import { DuplicateChecks } from './duplicate-checks';
import { EmailPolicy } from './email-policy';
import { InviteGate } from './invite-gate';
import { TENANT_ROLE_REPOSITORY } from './tenant-role.repository';
import { InMemoryTenantRoleRepository } from './in-memory-tenant-role.repository';
import { MikroTenantRoleRepository } from './mikro-tenant-role.repository';
import { SystemRolesUseCases, TenantRolesUseCases } from './tenant-roles.use-cases';
import { SystemRolesController, TenantRolesController } from './tenant-roles.controller';
import { AccessGrantCheck } from './access-grant-check';
import { TwoFactorLogin } from './two-factor-login.use-case';
import { LoginEvents } from './login-events';
import { GovernanceUseCases, PermissionRemovalSweep } from './governance.use-cases';
import { GovernanceController, StaffRolesController } from './governance.controller';
import { PERMISSION_REMOVAL_REPOSITORY } from './permission-removal.repository';
import { InMemoryPermissionRemovalRepository } from './in-memory-permission-removal.repository';
import { MikroPermissionRemovalRepository } from './mikro-permission-removal.repository';
import { GRANT_CHECK } from './contexts/auth/session/domain/ports/grant-check.port';
import { accessProviders } from '@shared/access';
import { AccessRefusedListener, AuthCallerAudience, AuthPermissions, AuthRefusalReporter } from './access-refusals';
import { ListSystemDeviceInventoryUseCase } from './list-system-device-inventory.use-case';
import { ListStillReportingDevicesUseCase } from './list-still-reporting-devices.use-case';
import { ListUnrecognisedDevicesUseCase } from './list-unrecognised-devices.use-case';
import { ManageUnrecognisedDeviceUseCase } from './manage-unrecognised-device.use-case';
import { TrackingGateClient } from './tracking-gate.client';
import { GetSystemDeviceDetailUseCase } from './get-system-device-detail.use-case';
import { ListSystemFeatureFlagsUseCase } from './list-system-feature-flags.use-case';
import { MikroActivityLogRepository } from './mikro-activity-log.repository';
import { MikroSupportTicketRepository } from './contexts/support/infrastructure/persistence/mikro-support-ticket.repository';
import { MikroSupportTicketAttachmentRepository } from './contexts/support/infrastructure/persistence/mikro-support-ticket-attachment.repository';
import { MikroSupportMessageRepository } from './contexts/support/infrastructure/persistence/mikro-support-message.repository';
import { MikroSystemFeatureFlagRepository } from './mikro-system-feature-flag.repository';
import { MikroSystemSettingsRepository } from './mikro-system-settings.repository';
import { MikroTenantOnboardingRepository } from './mikro-tenant-onboarding.repository';
import { ListSystemTenantsUseCase } from './list-system-tenants.use-case';
import { GetSystemTenantBillingUseCase } from './get-system-tenant-billing.use-case';
import { TENANT_COLLECTIONS_REPOSITORY } from './tenant-collections.repository';
import { MikroTenantCollectionsRepository } from './mikro-tenant-collections.repository';
import { InMemoryTenantCollectionsRepository } from './in-memory-tenant-collections.repository';
import { CancelSystemAdminInviteUseCase } from './cancel-system-admin-invite.use-case';
import { CreateSystemAdminInviteUseCase } from './create-system-admin-invite.use-case';
import { GetSystemSettingsUseCase } from './get-system-settings.use-case';
import { GetSystemSupportDashboardUseCase } from './contexts/support/application/use-cases/get-system-support-dashboard.use-case';
import { ListSystemSupportTicketsUseCase } from './contexts/support/application/use-cases/list-system-support-tickets.use-case';
import { GetSystemSupportTicketUseCase } from './contexts/support/application/use-cases/get-system-support-ticket.use-case';
import { UpdateSystemSupportTicketStatusUseCase } from './contexts/support/application/use-cases/update-system-support-ticket-status.use-case';
import { AssignSystemSupportTicketUseCase } from './contexts/support/application/use-cases/assign-system-support-ticket.use-case';
import { EscalateSystemSupportTicketUseCase } from './contexts/support/application/use-cases/escalate-system-support-ticket.use-case';
import { ListSystemSupportTicketMessagesUseCase } from './contexts/support/application/use-cases/list-system-support-ticket-messages.use-case';
import { SendSystemSupportMessageUseCase } from './contexts/support/application/use-cases/send-system-support-message.use-case';
import { ResendSystemAdminInviteUseCase } from './resend-system-admin-invite.use-case';
import { ResendSystemTenantInviteUseCase } from './resend-system-tenant-invite.use-case';
import { SYSTEM_FEATURE_FLAG_REPOSITORY } from './system-feature-flag.repository';
import { SYSTEM_SETTINGS_REPOSITORY } from './system-settings.repository';
import { SupportContactProvider } from './support-contact.provider';
import { UpdateSystemFeatureFlagUseCase } from './update-system-feature-flag.use-case';
import { FeatureFlagHistoryUseCase } from './feature-flag-history.use-case';
import { UpdateSystemSettingsUseCase } from './update-system-settings.use-case';
import { SystemSettingsChangedPublisher } from './system-settings-changed.publisher';
import { UpdateSystemTenantUseCase } from './update-system-tenant.use-case';
import { UpdateSystemTenantStatusUseCase } from './update-system-tenant-status.use-case';
import { SuperAdminBootstrapService } from './superadmin-bootstrap.service';
import { TENANT_ONBOARDING_REPOSITORY } from './tenant-onboarding.repository';
import { GetSystemHealthUseCase } from './get-system-health.use-case';
import { ExportSystemSupportTicketsUseCase } from './contexts/support/application/use-cases/export-system-support-tickets.use-case';
import { ListSystemEscalatedTicketsUseCase } from './contexts/support/application/use-cases/list-system-escalated-tickets.use-case';
import { ListSystemDeviceSetupRequestsUseCase } from './list-system-device-setup-requests.use-case';
import { ExportSystemDeviceSetupRequestsUseCase } from './export-system-device-setup-requests.use-case';
import { GetSystemDeviceSetupRequestUseCase } from './get-system-device-setup-request.use-case';
import { AssignSystemDeviceSetupRequestUseCase } from './assign-system-device-setup-request.use-case';
import { ConfirmSystemDeviceSetupPaymentUseCase } from './confirm-system-device-setup-payment.use-case';
import { InstallerDeviceSetupRequestsUseCases } from './installer-device-setup-requests.use-cases';
import {
  ReinstateSystemDeviceUseCase,
  DecommissionSystemDeviceUseCase,
  SuspendSystemDeviceUseCase,
} from './suspend-system-device.use-cases';
import {
  AssignSystemDevicesUseCase,
  ImportSystemDeviceStockUseCase,
  RetryDeviceProvisioningUseCase,
  UpdateSystemDeviceUseCase,
} from './update-system-device.use-cases';
import {
  ApproveSystemDeviceSetupRequestUseCase,
  GetSystemDeviceSetupSummaryUseCase,
  RejectSystemDeviceSetupRequestUseCase,
} from './decide-system-device-setup-request.use-cases';
import { InMemoryDeviceSetupRequestRepository } from './in-memory-device-setup-request.repository';
import { MikroDeviceSetupRequestRepository } from './mikro-device-setup-request.repository';
import { DEVICE_SETUP_REQUEST_REPOSITORY } from './device-setup-request.repository';
import { TENANT_BUSINESS_INFO_REPOSITORY } from './tenant-business-info.repository';
import { InMemoryTenantBusinessInfoRepository } from './in-memory-tenant-business-info.repository';
import { MikroTenantBusinessInfoRepository } from './mikro-tenant-business-info.repository';
import { KYC_DOCUMENT_REPOSITORY } from './tenant-kyc-document.repository';
import { InMemoryKycDocumentRepository } from './in-memory-tenant-kyc-document.repository';
import { MikroKycDocumentRepository } from './mikro-tenant-kyc-document.repository';
import {
  ApproveOnboardingApplicationUseCase,
  ConfirmOnboardingVerificationCodeUseCase,
  AddApplicationVehicleUseCase,
  CreateOnboardingApplicationUseCase,
  GetIndemnityTemplateUseCase,
  GetM2mLicensePlansUseCase,
  BILLING_AUDIT,
  BILLING_PRICE_CHANGE_REPOSITORY,
  BILLING_SETTINGS_REPOSITORY,
  CreateLicensePlanUseCase,
  GetInstallationPriceUseCase,
  GetLicensePlanUseCase,
  InMemoryBillingPriceChangeRepository,
  InMemoryBillingSettingsRepository,
  ListLicensePlansUseCase,
  ListPriceChangesUseCase,
  BILLING_SUMMARY_REPOSITORY,
  GetBillingSummaryUseCase,
  GetInvoiceUseCase,
  GetPaymentUseCase,
  INVOICE_NOTIFIER,
  INVOICE_NUMBER_ALLOCATOR,
  INVOICE_REPOSITORY,
  InMemoryBillingSummaryRepository,
  InMemoryInvoiceRepository,
  InMemoryPaymentHistoryRepository,
  InvoiceIssuanceService,
  ListInvoicesUseCase,
  ListPaymentsUseCase,
  MailerInvoiceNotifier,
  MikroBillingSummaryRepository,
  MikroInvoiceRepository,
  MikroPaymentHistoryRepository,
  PAYMENT_HISTORY_REPOSITORY,
  GetQuotationUseCase,
  InMemoryQuotationRepository,
  ListQuotationsUseCase,
  MikroQuotationRepository,
  OrderQuotationService,
  QUOTATION_NUMBER_ALLOCATOR,
  QUOTATION_REPOSITORY,
  MikroBillingPriceChangeRepository,
  MikroBillingSettingsRepository,
  SetLicensePlanActiveUseCase,
  UpdateInstallationPriceUseCase,
  UpdateLicensePlanUseCase,
  PlanFeaturesUseCases,
  PLAN_FEATURE_REPOSITORY,
  InMemoryPlanFeatureRepository,
  MikroPlanFeatureRepository,
  PlanFeaturesBootstrapService,
  VerifyApplicationPaymentUseCase,
  CompleteApplicationPaymentUseCase,
  ConfirmApplicationPaymentUseCase,
  CreateApplicationPaymentUseCase,
  GetApplicationOrderUseCase,
  GetOnboardingApplicationTimelineUseCase,
  InMemoryOnboardingPaymentRepository,
  MikroOnboardingPaymentRepository,
  ONBOARDING_PAYMENT_REPOSITORY,
  SetBillingEmailUseCase,
  INDEMNITY_AGREEMENT_REPOSITORY,
  IndemnityTemplateBootstrapService,
  InMemoryIndemnityAgreementRepository,
  InMemoryM2mLicensePlanRepository,
  M2M_LICENSE_PLAN_REPOSITORY,
  MikroIndemnityAgreementRepository,
  MikroM2mLicensePlanRepository,
  AbandonedApplicationSweepService,
  CompleteProvisioningUseCase,
  OnboardingProvisioningService,
  OnboardingStageSweepService,
  UnpaidOnboardingSweepService,
  OnboardingVerificationSweepService,
  ReviewOnboardingPaymentMismatchUseCase,
  RefundOnboardingPaymentUseCase,
  ApplicationPaymentNoticeService,
  RefundSettlementService,
  RefundReconciliationService,
  RefundReconciliationSweep,
  PaymentNoticeRetrySweep,
  ResendPaymentLinkUseCase,
  ResendChangesRequestedLinkUseCase,
  OnboardingKycListener,
  InMemoryVerificationResultRepository,
  MikroVerificationResultRepository,
  VERIFICATION_RESULT_REPOSITORY,
  DuplicateIdentityError,
  IDENTITY_CLAIM_REPOSITORY,
  InMemoryIdentityClaimRepository,
  MikroIdentityClaimRepository,
  InMemoryOrganizationNameRegistry,
  MikroOrganizationNameRegistry,
  ORGANIZATION_NAME_REGISTRY,
  PdfSignedAgreementRenderer,
  ResumeOnboardingApplicationUseCase,
  SIGNED_AGREEMENT_RENDERER,
  SignIndemnityAgreementUseCase,
  ImportApplicationVehiclesUseCase,
  RemoveApplicationDeviceRequestUseCase,
  RemoveApplicationVehicleUseCase,
  RequestApplicationDevicesUseCase,
  OnboardingDeviceInventoryService,
  UpdateApplicationVehicleUseCase,
  DeleteOnboardingApplicationDocumentUseCase,
  GetOnboardingApplicationDocumentLinkUseCase,
  GetOnboardingApplicationForReviewUseCase,
  GetOnboardingApplicationStatusUseCase,
  GetOnboardingApplicationUseCase,
  GetOnboardingReviewSummaryUseCase,
  InMemoryOnboardingApplicationRepository,
  ListOnboardingApplicationsUseCase,
  MikroOnboardingApplicationRepository,
  ONBOARDING_APPLICATION_REPOSITORY,
  MailerOnboardingAdminNotifier,
  MailerOnboardingDecisionNotifier,
  ONBOARDING_ADMIN_NOTIFIER,
  MailerOnboardingVerificationNotifier,
  NotificationSendClient,
  ONBOARDING_DECISION_NOTIFIER,
  ONBOARDING_VERIFICATION_NOTIFIER,
  RejectOnboardingApplicationUseCase,
  RequestOnboardingApplicationChangesUseCase,
  ResendOnboardingSetupLinkUseCase,
  ReviewOnboardingApplicationDocumentUseCase,
  SendOnboardingVerificationCodeUseCase,
  SubmitOnboardingApplicationUseCase,
  UpdateOnboardingApplicationUseCase,
  UploadOnboardingApplicationDocumentUseCase,
  OWNER_OPERATOR_ID_CHECK_REPOSITORY,
  OwnerOperatorIdCheckService,
  OwnerOperatorIdChecksAdmin,
  OwnerOperatorLivenessUseCases,
  InMemoryOwnerOperatorIdCheckRepository,
  SqlOwnerOperatorIdCheckRepository,
  VEHICLE_CHECK_REPOSITORY,
  OnboardingVehicleCheckService,
  InMemoryOnboardingVehicleCheckRepository,
  SqlOnboardingVehicleCheckRepository,
} from '@auth/onboarding';
import { OnboardingApplicationsController } from './onboarding-applications.controller';
import { OnboardingApplicationVehiclesController } from './onboarding-application-vehicles.controller';
import { OnboardingApplicationDevicesController } from './onboarding-application-devices.controller';
import { OnboardingApplicationPaymentController } from './onboarding-application-payment.controller';
import { OnboardingApplicationDocumentsController } from './onboarding-application-documents.controller';
import { OnboardingApplicationLivenessController } from './onboarding-application-liveness.controller';
import { KycLivenessWebhooksController } from './kyc-liveness-webhooks.controller';
import { OnboardingApplicationVerificationController } from './onboarding-application-verification.controller';
import { SystemOnboardingApplicationsController } from './system-onboarding-applications.controller';
import { SystemOnboardingDecisionsController } from './system-onboarding-decisions.controller';
import { PaymentEventService } from './payment-event.service';
import { GetOnboardingPlansUseCase } from './get-onboarding-plans.use-case';
import { CreatePaymentIntentUseCase } from './create-payment-intent.use-case';
import { ActivateSubscriptionUseCase } from './activate-subscription.use-case';
import { SubscribePaymentEventsUseCase } from './subscribe-payment-events.use-case';
import { SubmitEnterpriseEnquiryUseCase } from './submit-enterprise-enquiry.use-case';
import { GetSubscriptionCapsUseCase } from './get-subscription-caps.use-case';
import { GetBusinessInfoUseCase } from './get-business-info.use-case';
import { SaveBusinessInfoUseCase } from './save-business-info.use-case';
import { ListKycDocumentsUseCase } from './list-kyc-documents.use-case';
import { GetOnboardingStatusUseCase } from './get-onboarding-status.use-case';
import { SaveKycDocumentUseCase } from './save-kyc-document.use-case';
import { DeleteKycDocumentUseCase } from './delete-kyc-document.use-case';
import { SaveFeatureTogglesUseCase } from './save-feature-toggles.use-case';
import { CompleteOnboardingUseCase } from './complete-onboarding.use-case';
// Bundle carrier
import { BUNDLE_CARRIER_REPOSITORY } from './bundle-carrier.repository';
import { InMemoryBundleCarrierRepository } from './in-memory-bundle-carrier.repository';
import { MikroBundleCarrierRepository } from './mikro-bundle-carrier.repository';
import { TenantTelecomMasterController } from './tenant-telecom-master.controller';
// Bundle catalog
import { BUNDLE_CATALOG_REPOSITORY } from './bundle-catalog.repository';
import { InMemoryBundleCatalogRepository } from './in-memory-bundle-catalog.repository';
import { MikroBundleCatalogRepository } from './mikro-bundle-catalog.repository';
import { MtnM2mClient } from './contexts/mtn/mtn-m2m.client';
import { MtnBundleCatalogSyncService } from './contexts/mtn/mtn-bundle-catalog-sync.service';
import { MtnBundleCatalogSweepService } from './contexts/mtn/mtn-bundle-catalog-sweep.service';
import { SyncMtnBundleCatalogUseCase } from './sync-mtn-bundle-catalog.use-case';
// Tenant wallet
import { TENANT_WALLET_REPOSITORY } from './tenant-wallet.repository';
import { InMemoryTenantWalletRepository } from './in-memory-tenant-wallet.repository';
import { MikroTenantWalletRepository } from './mikro-tenant-wallet.repository';
// Wallet top-up
import { WALLET_TOP_UP_REPOSITORY } from './wallet-top-up.repository';
import { InMemoryWalletTopUpRepository } from './in-memory-wallet-top-up.repository';
import { MikroWalletTopUpRepository } from './mikro-wallet-top-up.repository';
// Spending limit
import { SPENDING_LIMIT_REPOSITORY } from './spending-limit.repository';
import { InMemorySpendingLimitRepository } from './in-memory-spending-limit.repository';
import { MikroSpendingLimitRepository } from './mikro-spending-limit.repository';
// Auto top-up
import { AUTO_TOP_UP_REPOSITORY } from './auto-topup.repository';
import { InMemoryAutoTopUpRepository } from './in-memory-auto-topup.repository';
import { MikroAutoTopUpRepository } from './mikro-auto-topup.repository';
// Bundle allocation
import { BUNDLE_ALLOCATION_REPOSITORY } from './bundle-allocation.repository';
import { InMemoryBundleAllocationRepository } from './in-memory-bundle-allocation.repository';
import { MikroBundleAllocationRepository } from './mikro-bundle-allocation.repository';
// Bundle transaction
import { BUNDLE_TRANSACTION_REPOSITORY } from './bundle-transaction.repository';
import { InMemoryBundleTransactionRepository } from './in-memory-bundle-transaction.repository';
import { MikroBundleTransactionRepository } from './mikro-bundle-transaction.repository';
// Device mapping file
import { DEVICE_MAPPING_FILE_REPOSITORY } from './device-mapping-file.repository';
import { InMemoryDeviceMappingFileRepository } from './in-memory-device-mapping-file.repository';
import { MikroDeviceMappingFileRepository } from './mikro-device-mapping-file.repository';
// SIM inventory use cases
import { ExportTenantWalletsUseCase } from './export-tenant-wallets.use-case';
import { ExportCrossTenantLedgerUseCase } from './export-cross-tenant-ledger.use-case';
// SIM request use cases
import { GetDeviceMappingTemplateUseCase } from './get-device-mapping-template.use-case';
import { UploadDeviceMappingCsvUseCase } from './upload-device-mapping-csv.use-case';
// Carrier / bundle catalog use cases
import { ListCarriersUseCase } from './list-carriers.use-case';
import { CreateSystemCarrierUseCase } from './create-system-carrier.use-case';
import { UpdateSystemCarrierUseCase } from './update-system-carrier.use-case';
import { ListBundleCatalogUseCase } from './list-bundle-catalog.use-case';
import { ListSystemBundleCatalogUseCase } from './list-system-bundle-catalog.use-case';
import { CreateSystemBundleUseCase } from './create-system-bundle.use-case';
import { UpdateSystemBundleUseCase } from './update-system-bundle.use-case';
import { DeleteSystemBundleUseCase } from './delete-system-bundle.use-case';
import { GetSystemBundleAdoptionUseCase } from './get-system-bundle-adoption.use-case';
// Data bundle dashboard use cases
import { GetBundleSummaryUseCase } from './get-bundle-summary.use-case';
import { GetWalletBalanceUseCase } from './get-wallet-balance.use-case';
import { TopupWalletUseCase } from './topup-wallet.use-case';
import { WalletTopUpReconcileService } from './wallet-top-up-reconcile.service';
import { SpendingLimitService } from './spending-limit.service';
import { ListWalletLedgerUseCase } from './list-wallet-ledger.use-case';
import { ListTransactionHistoryUseCase } from './list-transaction-history.use-case';
import { TRANSACTION_HISTORY_REPOSITORY } from './transaction-history.repository';
import { InMemoryTransactionHistoryRepository } from './in-memory-transaction-history.repository';
import { MikroTransactionHistoryRepository } from './mikro-transaction-history.repository';
import { WALLET_LEDGER_REPOSITORY } from './wallet-ledger.repository';
import { InMemoryWalletLedgerRepository } from './in-memory-wallet-ledger.repository';
import { MikroWalletLedgerRepository } from './mikro-wallet-ledger.repository';
import { INVOICE_NUMBER_REPOSITORY } from './invoice-number.repository';
import { InMemoryInvoiceNumberRepository } from './in-memory-invoice-number.repository';
import { MikroInvoiceNumberRepository } from './mikro-invoice-number.repository';
import { InvoiceNumberService } from './invoice-number.service';
import { SettleWalletTopUpUseCase } from './settle-wallet-top-up.use-case';
import { GetSpendingLimitUseCase } from './get-spending-limit.use-case';
import { SaveSpendingLimitUseCase } from './save-spending-limit.use-case';
import { DisableSpendingLimitUseCase } from './disable-spending-limit.use-case';
import { GetAutoTopupUseCase } from './get-auto-topup.use-case';
import { SaveAutoTopupUseCase } from './save-auto-topup.use-case';
import { DisableAutoTopupUseCase } from './disable-auto-topup.use-case';
import { ListBundleAllocationsUseCase } from './list-bundle-allocations.use-case';
import { GetBundleAllocationUseCase } from './get-bundle-allocation.use-case';
import { ExportBundleAllocationsUseCase } from './export-bundle-allocations.use-case';
import { AllocateBundleUseCase } from './allocate-bundle.use-case';
import { ListBundleTransactionsUseCase } from './list-bundle-transactions.use-case';
import { ExportBundleTransactionsUseCase } from './export-bundle-transactions.use-case';
import { GetSpendTrendUseCase } from './get-spend-trend.use-case';
import { GetSpendBreakdownUseCase } from './get-spend-breakdown.use-case';
import { GetCarrierDistributionUseCase } from './get-carrier-distribution.use-case';
import { GetSubscriptionUsageUseCase } from './get-subscription-usage.use-case';
import { ListBundleRatesUseCase } from './list-bundle-rates.use-case';
import { ExportBundleRatesUseCase } from './export-bundle-rates.use-case';

@Module({
  imports: [
    ConfigModule,
    CryptoModule,
    LoggerModule,
    MailerModule,
    PlatformUsageModule,
    ObjectStorageModule,
    EventBusModule,
    MetricsModule,
    // Registry checks and extraction: onboarding injects the two exported tokens.
    KycModule,
  ],
  controllers: [
    DeviceStockWaitlistController,
    DeviceOrdersController,
    TenantVehiclePapersController,
    SystemSupportPartnersController,
    AuthController,
    AuthAccountController,
    AuthActivityController,
    AppVersionController,
    InternalAccessController,
    CapabilitiesController,
    FeaturesController,
    PublicFeaturesController,
    TenantRolesController,
    SystemRolesController,
    GovernanceController,
    StaffRolesController,
    InstallerAuthController,
    InstallerPortalController,
    InstallerJobWorkController,
    InstallerDeviceRequestsController,
    InstallerNotificationsController,
    InstallerSettingsController,
    InstallerPasskeysController,
    InstallerSupportController,
    InternalInstallersController,
    InternalNotificationRecipientsController,
    InternalDeviceInsightsController,
    InternalTenantContactController,
    InternalOnboardingGateController,
    SystemInstallersController,
    SystemDevicePartnersController,
    PartnerPortalController,
    PartnerAccountController,
    PartnerSupportController,
    InstallerKycController,
    SystemInstallationOrdersController,
    SystemTrackerPortsController,
    InternalTrackerPortsController,
    SystemTrackerConnectionsController,
    SystemDeviceModelsController,
    OnboardingApplicationsController,
    OnboardingApplicationVehiclesController,
    OnboardingApplicationDevicesController,
    OnboardingApplicationPaymentController,
    OnboardingApplicationDocumentsController,
    OnboardingApplicationLivenessController,
    KycLivenessWebhooksController,
    OnboardingApplicationVerificationController,
    ContactController,
    InstallationController,
    SystemOnboardingApplicationsController,
    SystemOnboardingDecisionsController,
    MailCredentialsController,
    MailboxController,
    AdminMailCredentialsController,
    AdminMailboxController,
    PlatformAlertsController,
    AdminNotificationsController,
    InternalAdminNotificationsController,
    SystemAiController,
    SystemAuditController,
    TenantAuditLogController,
    TwoFactorController,
    PinController,
    CommunicationRatesController,
    OrganisationUpgradesController,
    InternalUsageController,
    InternalDeviceCatalogController,
    InternalDeviceStockController,
    InternalBundleCatalogController,
    PlatformWalletsController,
    SystemPlatformUsageController,
    InternalUsageEventsController,
    PlatformIntegrationCredentialsController,
    ProfileController,
    OrganizationController,
    SystemController,
    SystemAdminsController,
    SystemActivityController,
    SystemSubscriptionPlansController,
    SystemFeatureFlagsController,
    SystemReferenceDataController,
    SystemTenantsController,
    SystemTenantAccountController,
    SystemTenantRecordsController,
    SystemTenantTerminationController,
    SystemTelecomMasterController,
    TenantTelecomMasterController,
    SystemDevicesController,
    SystemDeviceCatalogController,
    SystemDeviceActionsController,
    ManufacturerStockImportController,
    SystemSimsController,
    SystemSimRequestsController,
    SystemSimBatchesController,
    SystemSimManagementController,
    SystemSupportController,
    SystemDeviceSetupController,
    SystemSupportTicketsController,
    SystemSecurityController,
    SupportTicketsController,
    SystemBillingController,
    SystemBillingPricingController,
    SystemBillingQuotationsController,
    SystemBillingInvoicesController,
    SystemBillingEnforcementController,
    TenantBillingController,
    TenantSubscriptionController,
    StorageUsageController,
    SuspensionsController,
    SystemKycController,
    OnboardingController,
    TenantSimsController,
    DataBundlesController,
    CommunicationsWalletController,
    CommunicationsEstimateController,
    ReadinessController,
    FileLinksController,
  ],
  providers: [
    EncryptedDocumentStore,
    DocumentEncryptionBackfillService,
    ...deviceStockProviders,
    ...deviceOrderProviders,
    ...devicePartnerProviders,
    ...fleetSyncProviders,
    {
      provide: APP_FILTER,
      inject: [HttpAdapterHost, EVENT_BUS],
      useFactory: (host: HttpAdapterHost, bus: EventBus) =>
        new SentryExceptionFilter(host, 'auth', systemErrorAlerts(bus, 'auth')),
    },
    RequestContextMiddleware,
    // Unified OTP/SMS. In-process for auth; other services call the internal route.
    GetMySupportSummaryUseCase,
    GetSupportOptionsUseCase,
    PreviewTicketContextUseCase,
    ExportMySupportTicketsUseCase,
    InMemorySupportPartnerAssignmentRepository,
    MikroSupportPartnerAssignmentRepository,
    {
      provide: SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY,
      inject: [InMemorySupportPartnerAssignmentRepository, MikroSupportPartnerAssignmentRepository, AppConfigService],
      useFactory: (
        inMemory: InMemorySupportPartnerAssignmentRepository,
        mikro: MikroSupportPartnerAssignmentRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    BackOfficeScope,
    SupportPartnersUseCases,
    SupportTicketAccess,
    SupportPartnerTicketHandover,
    RaiseStaffSupportTicketUseCase,
    AddStaffTicketAttachmentUseCase,
    InMemoryTenantSuspensionRepository,
    MikroTenantSuspensionRepository,
    {
      provide: TENANT_SUSPENSION_REPOSITORY,
      inject: [
        InMemoryTenantSuspensionRepository,
        MikroTenantSuspensionRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryTenantSuspensionRepository,
        mikro: MikroTenantSuspensionRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryTenantTerminationRepository,
    MikroTenantTerminationRepository,
    {
      provide: TENANT_TERMINATION_REPOSITORY,
      inject: [
        InMemoryTenantTerminationRepository,
        MikroTenantTerminationRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryTenantTerminationRepository,
        mikro: MikroTenantTerminationRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    TerminateSystemTenantUseCase,
    {
      provide: TENANT_ASSET_STORE,
      useFactory: defaultTenantAssetStore,
      inject: [AppConfigService, USER_REPOSITORY, SIM_REPOSITORY],
    },
    GetTenantResourceUseCase,
    GetTenantDocumentsUseCase,
    GetTenantAuditLogUseCase,
    MikroTenantNameReader,
    NoopTenantNameReader,
    {
      provide: TENANT_NAME_READER,
      inject: [NoopTenantNameReader, MikroTenantNameReader, AppConfigService],
      useFactory: (
        noop: NoopTenantNameReader,
        mikro: MikroTenantNameReader,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? noop : mikro),
    },
    ListAuditLogUseCase,
    TenantAuditLogUseCases,
    GetAuditFilterOptionsUseCase,
    VerifyAuditChainsUseCase,
    BeginTwoFactorEnrolmentUseCase,
    ConfirmTwoFactorEnrolmentUseCase,
    DisableTwoFactorUseCase,
    GetTwoFactorStatusUseCase,
    PinUseCases,
    PinLogin,
    PasskeyUseCases,
    InMemoryPasskeyRepository,
    MikroPasskeyRepository,
    {
      provide: PASSKEY_REPOSITORY,
      inject: [InMemoryPasskeyRepository, MikroPasskeyRepository, AppConfigService],
      useFactory: (inMemory: InMemoryPasskeyRepository, mikro: MikroPasskeyRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    { provide: AppCheckVerifier, inject: [AppConfigService], useFactory: (config: AppConfigService) => new AppCheckVerifier(config.appCheck) },
    InMemoryPinRepository,
    MikroPinRepository,
    {
      provide: PIN_REPOSITORY,
      inject: [InMemoryPinRepository, MikroPinRepository, AppConfigService],
      useFactory: (inMemory: InMemoryPinRepository, mikro: MikroPinRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    InMemoryTwoFactorRepository,
    MikroTwoFactorRepository,
    {
      provide: TWO_FACTOR_REPOSITORY,
      inject: [InMemoryTwoFactorRepository, MikroTwoFactorRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryTwoFactorRepository,
        mikro: MikroTwoFactorRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    SystemSessionPolicyAdapter,
    { provide: SESSION_POLICY_READER, useExisting: SystemSessionPolicyAdapter },
    { provide: REGISTRATION_POLICY, useExisting: SystemSessionPolicyAdapter },
    AiGatewayService,
    GetAiGovernanceUseCase,
    UpdateAiGovernanceUseCase,
    GetAiUsageUseCase,
    ListAiRequestsUseCase,
    InMemoryAiGovernanceRepository,
    MikroAiGovernanceRepository,
    {
      provide: AI_GOVERNANCE_REPOSITORY,
      inject: [InMemoryAiGovernanceRepository, MikroAiGovernanceRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryAiGovernanceRepository,
        mikro: MikroAiGovernanceRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryAiRequestLogRepository,
    MikroAiRequestLogRepository,
    {
      provide: AI_REQUEST_LOG_REPOSITORY,
      inject: [InMemoryAiRequestLogRepository, MikroAiRequestLogRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryAiRequestLogRepository,
        mikro: MikroAiRequestLogRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    LoginRateLimitGuard,
    IdempotencyGuard,
    RedisClientProvider,
    // User repository
    InMemoryUserRepository,
    MikroUserRepository,
    InMemoryTenantRoleRepository,
    MikroTenantRoleRepository,
    {
      provide: TENANT_ROLE_REPOSITORY,
      inject: [InMemoryTenantRoleRepository, MikroTenantRoleRepository, AppConfigService],
      useFactory: (inMemory: InMemoryTenantRoleRepository, mikro: MikroTenantRoleRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    InMemoryPermissionRemovalRepository,
    MikroPermissionRemovalRepository,
    {
      provide: PERMISSION_REMOVAL_REPOSITORY,
      inject: [InMemoryPermissionRemovalRepository, MikroPermissionRemovalRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryPermissionRemovalRepository,
        mikro: MikroPermissionRemovalRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    AccessResolver,
    FeatureFlagsService,
    KycGate,
    DuplicateChecks,
    EmailPolicy,
    InviteGate,
    TenantOrganizationTypeReader,
    AccessChangeNotifier,
    TenantRolesUseCases,
    SystemRolesUseCases,
    GovernanceUseCases,
    TwoFactorLogin,
    LoginEvents,
    PermissionRemovalSweep,
    { provide: GRANT_CHECK, useClass: AccessGrantCheck },
    {
      provide: USER_REPOSITORY,
      inject: [InMemoryUserRepository, MikroUserRepository, AppConfigService, AccessChangeNotifier, EmailBloomService],
      useFactory: (
        inMemory: InMemoryUserRepository,
        mikro: MikroUserRepository,
        config: AppConfigService,
        access: AccessChangeNotifier,
        takenEmails: EmailBloomService,
      ) => new AccessNotifyingUserRepository(config.persistence.backend === 'in-memory' ? inMemory : mikro, access, takenEmails),
    },

    // Identity provider
    DbIdentityProvider,
    {
      provide: IDENTITY_PROVIDER,
      useExisting: DbIdentityProvider,
    },

    // Token service
    UserTokenService,
    {
      provide: TOKEN_SERVICE,
      useExisting: UserTokenService,
    },
    UuidIdGenerator,
    {
      provide: ID_GENERATOR,
      useExisting: UuidIdGenerator,
    },
    ScryptPasswordHasher,
    {
      provide: PASSWORD_HASHER,
      useExisting: ScryptPasswordHasher,
    },
    MailerAuthNotifier,
    {
      provide: AUTH_NOTIFIER,
      useExisting: MailerAuthNotifier,
    },
    AuthPersistenceHealthCheck,
    {
      provide: AUTH_HEALTH_CHECK,
      useExisting: AuthPersistenceHealthCheck,
    },

    // Session store
    InMemorySessionStore,
    MikroSessionStore,
    {
      provide: SESSION_STORE,
      inject: [InMemorySessionStore, MikroSessionStore, AppConfigService],
      useFactory: (
        inMemoryStore: InMemorySessionStore,
        mikroStore: MikroSessionStore,
        config: AppConfigService,
      ) =>
        config.persistence.backend === 'in-memory' ? inMemoryStore : mikroStore,
    },

    // Invite repository
    InMemoryInviteRepository,
    MikroInviteRepository,
    {
      provide: INVITE_REPOSITORY,
      inject: [
        InMemoryInviteRepository,
        MikroInviteRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryInviteRepository,
        mikro: MikroInviteRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },

    // Password reset store
    InMemoryPasswordResetStore,
    MikroPasswordResetStore,
    {
      provide: PASSWORD_RESET_STORE,
      inject: [
        InMemoryPasswordResetStore,
        MikroPasswordResetStore,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryPasswordResetStore,
        mikro: MikroPasswordResetStore,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },

    // Organization settings repository
    InMemoryOrganizationSettingsRepository,
    MikroOrganizationSettingsRepository,
    {
      provide: ORGANIZATION_SETTINGS_REPOSITORY,
      inject: [
        InMemoryOrganizationSettingsRepository,
        MikroOrganizationSettingsRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryOrganizationSettingsRepository,
        mikro: MikroOrganizationSettingsRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },

    InMemorySystemSettingsRepository,
    MikroSystemSettingsRepository,
    {
      provide: SYSTEM_SETTINGS_REPOSITORY,
      inject: [
        InMemorySystemSettingsRepository,
        MikroSystemSettingsRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemorySystemSettingsRepository,
        mikro: MikroSystemSettingsRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    SupportContactProvider,

    InMemorySystemFeatureFlagRepository,
    MikroSystemFeatureFlagRepository,
    {
      provide: SYSTEM_FEATURE_FLAG_REPOSITORY,
      inject: [
        InMemorySystemFeatureFlagRepository,
        MikroSystemFeatureFlagRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemorySystemFeatureFlagRepository,
        mikro: MikroSystemFeatureFlagRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },

    InMemoryActivityLogRepository,
    MikroActivityLogRepository,
    {
      provide: ACTIVITY_LOG_REPOSITORY,
      inject: [
        InMemoryActivityLogRepository,
        MikroActivityLogRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryActivityLogRepository,
        mikro: MikroActivityLogRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryTenantOnboardingRepository,
    MikroTenantOnboardingRepository,
    {
      provide: TENANT_ONBOARDING_REPOSITORY,
      inject: [
        InMemoryTenantOnboardingRepository,
        MikroTenantOnboardingRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryTenantOnboardingRepository,
        mikro: MikroTenantOnboardingRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    ...deviceCatalogProviders,
    InMemorySubscriptionPlanRepository,
    MikroSubscriptionPlanRepository,
    {
      provide: SUBSCRIPTION_PLAN_REPOSITORY,
      inject: [
        InMemorySubscriptionPlanRepository,
        MikroSubscriptionPlanRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemorySubscriptionPlanRepository,
        mikro: MikroSubscriptionPlanRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    SubscriptionPlansBootstrapService,
    CheckTenantSeatLimitUseCase,
    InMemoryTenantFieldActivityReader,
    MikroTenantFieldActivityReader,
    {
      provide: TENANT_FIELD_ACTIVITY_READER,
      inject: [InMemoryTenantFieldActivityReader, MikroTenantFieldActivityReader, AppConfigService],
      useFactory: (
        inMemory: InMemoryTenantFieldActivityReader,
        mikro: MikroTenantFieldActivityReader,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    ...simsProviders,

    InMemoryAuthEventRepository,
    MikroAuthEventRepository,
    {
      provide: AUTH_EVENT_REPOSITORY,
      inject: [InMemoryAuthEventRepository, MikroAuthEventRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryAuthEventRepository,
        mikro: MikroAuthEventRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryBlockedIpRepository,
    MikroBlockedIpRepository,
    {
      provide: BLOCKED_IP_REPOSITORY,
      inject: [InMemoryBlockedIpRepository, MikroBlockedIpRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryBlockedIpRepository,
        mikro: MikroBlockedIpRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryAutoBlockRuleRepository,
    MikroAutoBlockRuleRepository,
    {
      provide: AUTO_BLOCK_RULE_REPOSITORY,
      inject: [InMemoryAutoBlockRuleRepository, MikroAutoBlockRuleRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryAutoBlockRuleRepository,
        mikro: MikroAutoBlockRuleRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemorySecurityEventRepository,
    MikroSecurityEventRepository,
    {
      provide: SECURITY_EVENT_REPOSITORY,
      inject: [InMemorySecurityEventRepository, MikroSecurityEventRepository, AppConfigService],
      useFactory: (
        inMemory: InMemorySecurityEventRepository,
        mikro: MikroSecurityEventRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    RecordAuthEventUseCase,
    IpBlockGuard,
    ListSystemAuthEventsUseCase,
    ListSystemFailedLoginsUseCase,
    ListAutoBlockRulesUseCase,
    UpdateAutoBlockRuleUseCase,
    ListSecurityEventsUseCase,
    GetSecurityOverviewUseCase,

    InMemorySupportTicketRepository,
    MikroSupportTicketRepository,
    {
      provide: SUPPORT_TICKET_REPOSITORY,
      inject: [InMemorySupportTicketRepository, MikroSupportTicketRepository, AppConfigService],
      useFactory: (
        inMemory: InMemorySupportTicketRepository,
        mikro: MikroSupportTicketRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemorySupportMessageRepository,
    MikroSupportMessageRepository,
    {
      provide: SUPPORT_MESSAGE_REPOSITORY,
      inject: [InMemorySupportMessageRepository, MikroSupportMessageRepository, AppConfigService],
      useFactory: (
        inMemory: InMemorySupportMessageRepository,
        mikro: MikroSupportMessageRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemorySupportTicketAttachmentRepository,
    MikroSupportTicketAttachmentRepository,
    {
      provide: SUPPORT_TICKET_ATTACHMENT_REPOSITORY,
      inject: [InMemorySupportTicketAttachmentRepository, MikroSupportTicketAttachmentRepository, AppConfigService],
      useFactory: (
        inMemory: InMemorySupportTicketAttachmentRepository,
        mikro: MikroSupportTicketAttachmentRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemorySupportTicketCsatRepository,
    MikroSupportTicketCsatRepository,
    {
      provide: SUPPORT_TICKET_CSAT_REPOSITORY,
      inject: [InMemorySupportTicketCsatRepository, MikroSupportTicketCsatRepository, AppConfigService],
      useFactory: (
        inMemory: InMemorySupportTicketCsatRepository,
        mikro: MikroSupportTicketCsatRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    MyTicketCsatUseCases,
    GetMyTicketAttachmentLinkUseCase,
    { provide: TICKET_FILE_SCANNER, useClass: UnscannedTicketFileScanner },
    SupportTicketNotifierService,
    TicketAttachmentUploaderService,
    CreateSupportTicketUseCase,
    ListMySupportTicketsUseCase,
    GetMySupportTicketUseCase,
    ReplyToMySupportTicketUseCase,
    CloseMySupportTicketUseCase,
    ReopenMySupportTicketUseCase,
    AddMyTicketAttachmentUseCase,

    // Use cases
    LoginUseCase,
    ChangeSystemPasswordUseCase,
    CreateSystemAdminUseCase,
    CreateSystemAdminInviteUseCase,
    CreateSystemTenantUseCase,
    CancelSystemAdminInviteUseCase,
    DeleteSystemTenantUseCase,
    ExportSystemDeviceInventoryUseCase,
    ExportSystemTenantsUseCase,
    RefreshUseCase,
    GetMeUseCase,
    GetHealthUseCase,
    InviteUserUseCase,
    ValidateInviteUseCase,
    RegisterInvitedUseCase,
    ForgotPasswordUseCase,
    ResendVerificationUseCase,
    GetTenantStatusUseCase,
    IngestLicenceReader,
    FirstPaymentReader,
    PaystackGateway,
    PaymentGatewayRegistry,
    // Bound once, here. Every use case that takes money depends on the port, so
    // a second provider is a change to this line rather than to those flows.
    { provide: PAYMENT_GATEWAY, useExisting: PaystackGateway },
    // Every adapter that could have sent a callback. Adding a provider means
    // adding it to this list; the webhook endpoint itself does not change.
    {
      provide: PAYMENT_GATEWAYS,
      inject: [PaystackGateway],
      useFactory: (paystack: PaystackGateway) => [paystack],
    },
    SaveMailCredentialsUseCase,
    GetMailCredentialsUseCase,
    DeleteMailCredentialsUseCase,
    ImapMailboxReader,
    SmtpImapMailSender,
    { provide: MAILBOX_READER, useExisting: ImapMailboxReader },
    { provide: MAILBOX_FLAGS_WRITER, useExisting: ImapMailboxReader },
    { provide: MAILBOX_SENDER, useExisting: SmtpImapMailSender },
    InMemoryMailboxRepository,
    MikroMailboxRepository,
    {
      provide: MAILBOX_REPOSITORY,
      inject: [InMemoryMailboxRepository, MikroMailboxRepository, AppConfigService],
      useFactory: (
        inMemory: MailboxRepository,
        mikro: MailboxRepository,
        config: AppConfigService,
      ): MailboxRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    SyncMailboxUseCase,
    SendMailUseCase,
    ListMailboxUseCase,
    DownloadAttachmentUseCase,
    UpdateMessageFlagsUseCase,
    PlatformAlertSettingsUseCase,
    CommunicationRateService,
    ChargeUsageUseCase,
    EntitlementService,
    UpdatePlanEntitlementsUseCase,
    StorageQuotaService,
    FleetFactsService,
    FleetStorageClient,
    PlatformAlertPublisher,
    TenantNotificationPublisher,
    RequestOrganisationUpgradeUseCase,
    ReviewOrganisationUpgradeUseCase,
    InMemoryOrganisationUpgradeRepository,
    MikroOrganisationUpgradeRepository,
    {
      provide: ORGANISATION_UPGRADE_REPOSITORY,
      inject: [
        InMemoryOrganisationUpgradeRepository,
        MikroOrganisationUpgradeRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: OrganisationUpgradeRepository,
        mikro: OrganisationUpgradeRepository,
        config: AppConfigService,
      ): OrganisationUpgradeRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    StorageReconciliationService,
    InMemoryStorageUsageRepository,
    MikroStorageUsageRepository,
    {
      provide: STORAGE_USAGE_REPOSITORY,
      inject: [InMemoryStorageUsageRepository, MikroStorageUsageRepository, AppConfigService],
      useFactory: (
        inMemory: StorageUsageRepository,
        mikro: StorageUsageRepository,
        config: AppConfigService,
      ): StorageUsageRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    PlanEntitlementsBootstrapService,
    InMemoryPlanEntitlementsRepository,
    MikroPlanEntitlementsRepository,
    {
      provide: PLAN_ENTITLEMENTS_REPOSITORY,
      inject: [
        InMemoryPlanEntitlementsRepository,
        MikroPlanEntitlementsRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: PlanEntitlementsRepository,
        mikro: PlanEntitlementsRepository,
        config: AppConfigService,
      ): PlanEntitlementsRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    InMemoryCommunicationRatesRepository,
    MikroCommunicationRatesRepository,
    {
      provide: COMMUNICATION_RATES_REPOSITORY,
      inject: [
        InMemoryCommunicationRatesRepository,
        MikroCommunicationRatesRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: CommunicationRatesRepository,
        mikro: CommunicationRatesRepository,
        config: AppConfigService,
      ): CommunicationRatesRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    InMemoryPlatformAlertSettingsRepository,
    MikroPlatformAlertSettingsRepository,
    {
      provide: PLATFORM_ALERT_SETTINGS_REPOSITORY,
      inject: [
        InMemoryPlatformAlertSettingsRepository,
        MikroPlatformAlertSettingsRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: PlatformAlertSettingsRepository,
        mikro: PlatformAlertSettingsRepository,
        config: AppConfigService,
      ): PlatformAlertSettingsRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    InMemoryAdminNotificationRepository,
    MikroAdminNotificationRepository,
    {
      provide: ADMIN_NOTIFICATION_REPOSITORY,
      inject: [InMemoryAdminNotificationRepository, MikroAdminNotificationRepository, AppConfigService],
      useFactory: (
        inMemory: AdminNotificationRepository,
        mikro: AdminNotificationRepository,
        config: AppConfigService,
      ): AdminNotificationRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    AdminNotificationsUseCases,
    SendTestAlertUseCase,
    UpdatePlatformIntegrationCredentialsUseCase,
    AiRouterService,
    InMemoryPlatformIntegrationCredentialsRepository,
    MikroPlatformIntegrationCredentialsRepository,
    {
      provide: PLATFORM_INTEGRATION_CREDENTIALS_REPOSITORY,
      inject: [
        InMemoryPlatformIntegrationCredentialsRepository,
        MikroPlatformIntegrationCredentialsRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: PlatformIntegrationCredentialsRepository,
        mikro: PlatformIntegrationCredentialsRepository,
        config: AppConfigService,
      ): PlatformIntegrationCredentialsRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    // The only piece that decides where the sync runs. Moving the mail work to
    // its own service means moving this registration, not the logic.
    MailboxSyncScheduler,
    ImapMailboxWatcher,
    { provide: MAILBOX_WATCHER, useExisting: ImapMailboxWatcher },
    MailboxIdleSupervisor,
    InMemoryMailCredentialsRepository,
    MikroMailCredentialsRepository,
    {
      provide: MAIL_CREDENTIALS_REPOSITORY,
      inject: [InMemoryMailCredentialsRepository, MikroMailCredentialsRepository, AppConfigService],
      useFactory: (
        inMemory: MailCredentialsRepository,
        mikro: MailCredentialsRepository,
        config: AppConfigService,
      ): MailCredentialsRepository =>
        config.persistence.backend === 'mikro-orm' ? mikro : inMemory,
    },
    VerifyResetUseCase,
    ResetPasswordUseCase,
    ChangeRoleUseCase,
    LogoutUseCase,
    GetProfileUseCase,
    ListSystemAdminsUseCase,
    ListOrganizationUsersUseCase,
    UpdateProfileUseCase,
    UpdateOrganizationUserUseCase,
    UpdateOrganizationUserStatusUseCase,
    UpdateSystemAdminStatusUseCase,
    DeleteSystemAdminUseCase,
    ResendPendingInviteUseCase,
    RemoveOrganizationUserUseCase,
    RevokePendingInviteUseCase,
    UpdatePendingInviteUseCase,
    ChangePasswordUseCase,
    GetNotificationPreferencesUseCase,
    UpdateNotificationPreferencesUseCase,
    GetDispatcherPreferencesUseCase,
    UpdateDispatcherPreferencesUseCase,
    GetOrganizationSettingsUseCase,
    UpdateOrganizationSettingsUseCase,
    VerifyEmailUseCase,
    CompleteProfileUseCase,
    ActivityLogService,
    ActivityLogListener,
    PlatformUsageListener,
    PlatformUsageAdminUseCases,
    ComplianceReminderListener,
    GetActivityLogUseCase,
    GetSystemSettingsUseCase,
    GetSystemDashboardUseCase,
    GetSystemDeviceSummaryUseCase,
    GetSystemSubscriptionPlansUseCase,
    UpdateSubscriptionPlanPriceUseCase,
    GetSystemActivityLogUseCase,
    ListSystemAdminInvitesUseCase,
    ListMisplacedSystemAccountsUseCase,
    InternalCallerService,
    OnboardingGate,
    OnboardingSettledGuard,
    AuthRefusalReporter,
    AccessRefusedListener,
    ...accessProviders({ callers: AuthCallerAudience, reporter: AuthRefusalReporter, permissions: AuthPermissions }),
    ListSystemDeviceInventoryUseCase,
    ListStillReportingDevicesUseCase,
    ListUnrecognisedDevicesUseCase,
    ManageUnrecognisedDeviceUseCase,
    TrackingGateClient,
    GetSystemDeviceDetailUseCase,
    ListSystemFeatureFlagsUseCase,
    ListSystemTenantsUseCase,
    GetSystemTenantBillingUseCase,
    InMemoryTenantCollectionsRepository,
    MikroTenantCollectionsRepository,
    {
      provide: TENANT_COLLECTIONS_REPOSITORY,
      inject: [InMemoryTenantCollectionsRepository, MikroTenantCollectionsRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryTenantCollectionsRepository,
        mikro: MikroTenantCollectionsRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    GetSystemTenantsSummaryUseCase,
    GetSystemRevenueByMonthUseCase,
    GetSystemDeviceManufacturersUseCase,
    GetSystemDeviceMessageRateUseCase,
    GetSystemTenantGrowthUseCase,
    InMemoryTenantQuotaOverridesRepository,
    MikroTenantQuotaOverridesRepository,
    {
      provide: TENANT_QUOTA_OVERRIDES_REPOSITORY,
      inject: [InMemoryTenantQuotaOverridesRepository, MikroTenantQuotaOverridesRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryTenantQuotaOverridesRepository,
        mikro: MikroTenantQuotaOverridesRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    UpdateTenantQuotasUseCase,
    InMemoryTenantDataExportRepository,
    MikroTenantDataExportRepository,
    {
      provide: TENANT_DATA_EXPORT_REPOSITORY,
      inject: [InMemoryTenantDataExportRepository, MikroTenantDataExportRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryTenantDataExportRepository,
        mikro: MikroTenantDataExportRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryTenantExportFileStore,
    ObjectStorageTenantExportFileStore,
    {
      provide: TENANT_EXPORT_FILE_STORE,
      inject: [InMemoryTenantExportFileStore, ObjectStorageTenantExportFileStore, AppConfigService],
      useFactory: (
        inMemory: InMemoryTenantExportFileStore,
        objectStorage: ObjectStorageTenantExportFileStore,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : objectStorage),
    },
    TenantExportBuilder,
    RequestTenantExportUseCase,
    ListTenantExportsUseCase,
    DownloadTenantExportUseCase,
    InMemoryTenantGrowthRepository,
    MikroTenantGrowthRepository,
    {
      provide: TENANT_GROWTH_REPOSITORY,
      inject: [InMemoryTenantGrowthRepository, MikroTenantGrowthRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryTenantGrowthRepository,
        mikro: MikroTenantGrowthRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    GetSystemTenantUseCase,
    GetSystemTenantOnboardingReferenceDataUseCase,
    ResendSystemAdminInviteUseCase,
    ResendSystemTenantInviteUseCase,
    UpdateSystemFeatureFlagUseCase,
    FeatureFlagHistoryUseCase,
    UpdateSystemSettingsUseCase,
    SystemSettingsChangedPublisher,
    UpdateSystemTenantUseCase,
    UpdateSystemTenantStatusUseCase,
    GetSystemSupportDashboardUseCase,
    ListSystemSupportTicketsUseCase,
    GetSystemSupportTicketUseCase,
    UpdateSystemSupportTicketStatusUseCase,
    AssignSystemSupportTicketUseCase,
    EscalateSystemSupportTicketUseCase,
    ListSystemSupportTicketMessagesUseCase,
    SendSystemSupportMessageUseCase,
    GetSystemHealthUseCase,
    ExportSystemSupportTicketsUseCase,
    ListSystemEscalatedTicketsUseCase,
    InMemoryDeviceSetupRequestRepository,
    MikroDeviceSetupRequestRepository,
    {
      provide: DEVICE_SETUP_REQUEST_REPOSITORY,
      inject: [InMemoryDeviceSetupRequestRepository, MikroDeviceSetupRequestRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryDeviceSetupRequestRepository,
        mikro: MikroDeviceSetupRequestRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    ListSystemDeviceSetupRequestsUseCase,
    ExportSystemDeviceSetupRequestsUseCase,
    GetSystemDeviceSetupRequestUseCase,
    AssignSystemDeviceSetupRequestUseCase,
    RejectSystemDeviceSetupRequestUseCase,
    ApproveSystemDeviceSetupRequestUseCase,
    ConfirmSystemDeviceSetupPaymentUseCase,
    InstallerDeviceSetupRequestsUseCases,
    SuspendSystemDeviceUseCase,
    ReinstateSystemDeviceUseCase,
    DecommissionSystemDeviceUseCase,
    UpdateSystemDeviceUseCase,
    AssignSystemDevicesUseCase,
    ImportSystemDeviceStockUseCase,
    RetryDeviceProvisioningUseCase,
    GetSystemDeviceSetupSummaryUseCase,
    SuperAdminBootstrapService,
    // Onboarding repositories
    InMemoryTenantBusinessInfoRepository,
    MikroTenantBusinessInfoRepository,
    {
      provide: TENANT_BUSINESS_INFO_REPOSITORY,
      inject: [InMemoryTenantBusinessInfoRepository, MikroTenantBusinessInfoRepository, AppConfigService],
      useFactory: (inMemory: InMemoryTenantBusinessInfoRepository, mikro: MikroTenantBusinessInfoRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    InMemoryKycDocumentRepository,
    MikroKycDocumentRepository,
    {
      provide: KYC_DOCUMENT_REPOSITORY,
      inject: [InMemoryKycDocumentRepository, MikroKycDocumentRepository, AppConfigService],
      useFactory: (inMemory: InMemoryKycDocumentRepository, mikro: MikroKycDocumentRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    CreateOnboardingApplicationUseCase,
    InMemoryM2mLicensePlanRepository,
    MikroM2mLicensePlanRepository,
    {
      provide: M2M_LICENSE_PLAN_REPOSITORY,
      inject: [
        InMemoryM2mLicensePlanRepository,
        MikroM2mLicensePlanRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryM2mLicensePlanRepository,
        mikro: MikroM2mLicensePlanRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryPlanFeatureRepository,
    MikroPlanFeatureRepository,
    {
      provide: PLAN_FEATURE_REPOSITORY,
      inject: [InMemoryPlanFeatureRepository, MikroPlanFeatureRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryPlanFeatureRepository,
        mikro: MikroPlanFeatureRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    PlanFeaturesUseCases,
    GetM2mLicensePlansUseCase,
    InMemoryBillingPriceChangeRepository,
    MikroBillingPriceChangeRepository,
    {
      provide: BILLING_PRICE_CHANGE_REPOSITORY,
      inject: [InMemoryBillingPriceChangeRepository, MikroBillingPriceChangeRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryBillingPriceChangeRepository,
        mikro: MikroBillingPriceChangeRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryBillingSettingsRepository,
    MikroBillingSettingsRepository,
    {
      provide: BILLING_SETTINGS_REPOSITORY,
      inject: [InMemoryBillingSettingsRepository, MikroBillingSettingsRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryBillingSettingsRepository,
        mikro: MikroBillingSettingsRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryEnforcementSettingsRepository,
    MikroEnforcementSettingsRepository,
    {
      provide: ENFORCEMENT_SETTINGS_REPOSITORY,
      inject: [InMemoryEnforcementSettingsRepository, MikroEnforcementSettingsRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryEnforcementSettingsRepository,
        mikro: MikroEnforcementSettingsRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryEnforcementQueriesRepository,
    MikroEnforcementQueriesRepository,
    {
      provide: ENFORCEMENT_QUERIES_REPOSITORY,
      inject: [InMemoryEnforcementQueriesRepository, MikroEnforcementQueriesRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryEnforcementQueriesRepository,
        mikro: MikroEnforcementQueriesRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    EnforcementPlanService,
    TenantSuspensionService,
    InMemoryArrearsRepository,
    MikroArrearsRepository,
    {
      provide: ARREARS_REPOSITORY,
      inject: [InMemoryArrearsRepository, MikroArrearsRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryArrearsRepository,
        mikro: MikroArrearsRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryEnforcementNoticeRepository,
    MikroEnforcementNoticeRepository,
    {
      provide: ENFORCEMENT_NOTICE_REPOSITORY,
      inject: [InMemoryEnforcementNoticeRepository, MikroEnforcementNoticeRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryEnforcementNoticeRepository,
        mikro: MikroEnforcementNoticeRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryEnforcementRunRepository,
    MikroEnforcementRunRepository,
    {
      provide: ENFORCEMENT_RUN_REPOSITORY,
      inject: [InMemoryEnforcementRunRepository, MikroEnforcementRunRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryEnforcementRunRepository,
        mikro: MikroEnforcementRunRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    MailerEnforcementNotifier,
    { provide: ENFORCEMENT_NOTIFIER, useExisting: MailerEnforcementNotifier },
    EnforcementAudit,
    EnforcementNoticeService,
    EnforcementRestoreService,
    EnforcementSweepService,
    InMemoryLicencePeriodRepository,
    MikroLicencePeriodRepository,
    {
      provide: LICENCE_PERIOD_REPOSITORY,
      inject: [InMemoryLicencePeriodRepository, MikroLicencePeriodRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryLicencePeriodRepository,
        mikro: MikroLicencePeriodRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryRenewalFactsReader,
    MikroRenewalFactsReader,
    {
      provide: RENEWAL_FACTS_READER,
      inject: [InMemoryRenewalFactsReader, MikroRenewalFactsReader, AppConfigService],
      useFactory: (
        inMemory: InMemoryRenewalFactsReader,
        mikro: MikroRenewalFactsReader,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    RenewalAudit,
    RenewalInvoiceService,
    RenewalSweepService,
    InMemorySubscriptionLifecycleRepository,
    MikroSubscriptionLifecycleRepository,
    {
      provide: SUBSCRIPTION_LIFECYCLE_REPOSITORY,
      inject: [InMemorySubscriptionLifecycleRepository, MikroSubscriptionLifecycleRepository, AppConfigService],
      useFactory: (
        inMemory: InMemorySubscriptionLifecycleRepository,
        mikro: MikroSubscriptionLifecycleRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    SubscriptionNoticeService,
    SubscriptionLifecycleService,
    BundleExpirySweepService,
    RecordBundleUsageUseCase,
    CarrierUsageSyncService,
    EmailDigestService,
    DeviceRequestReceiptsService,
    { provide: CARRIER_USAGE_FEEDS, useValue: [] },
    SettleRenewalPaymentUseCase,
    ListTenantInvoicesUseCase,
    GetTenantInvoiceUseCase,
    GetTenantLicenceUseCase,
    GetTenantBillingContactUseCase,
    ListTenantQuotationsUseCase,
    GetTenantQuotationUseCase,
    ListTenantPaymentsUseCase,
    GetTenantPaymentUseCase,
    GetTenantBillingOverviewUseCase,
    ListTenantBillingActivityUseCase,
    GetTenantSubscriptionActivityUseCase,
    PayRenewalFromWalletUseCase,
    PayRenewalByCardUseCase,
    GetEnforcementSettingsUseCase,
    UpdateEnforcementSettingsUseCase,
    ListEnforcementUseCase,
    PreviewEnforcementUseCase,
    ActivityLogBillingAudit,
    { provide: BILLING_AUDIT, useExisting: ActivityLogBillingAudit },
    BillingActorResolver,
    ListLicensePlansUseCase,
    GetLicensePlanUseCase,
    CreateLicensePlanUseCase,
    UpdateLicensePlanUseCase,
    SetLicensePlanActiveUseCase,
    ListPriceChangesUseCase,
    InMemoryQuotationRepository,
    MikroQuotationRepository,
    {
      provide: QUOTATION_REPOSITORY,
      inject: [InMemoryQuotationRepository, MikroQuotationRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryQuotationRepository,
        mikro: MikroQuotationRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InvoiceSeriesQuotationNumbers,
    { provide: QUOTATION_NUMBER_ALLOCATOR, useExisting: InvoiceSeriesQuotationNumbers },
    OrderQuotationService,
    ListQuotationsUseCase,
    GetQuotationUseCase,
    InMemoryInvoiceRepository,
    MikroInvoiceRepository,
    {
      provide: INVOICE_REPOSITORY,
      inject: [InMemoryInvoiceRepository, MikroInvoiceRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryInvoiceRepository,
        mikro: MikroInvoiceRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryPaymentHistoryRepository,
    MikroPaymentHistoryRepository,
    {
      provide: PAYMENT_HISTORY_REPOSITORY,
      inject: [InMemoryPaymentHistoryRepository, MikroPaymentHistoryRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryPaymentHistoryRepository,
        mikro: MikroPaymentHistoryRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryBillingSummaryRepository,
    MikroBillingSummaryRepository,
    {
      provide: BILLING_SUMMARY_REPOSITORY,
      inject: [InMemoryBillingSummaryRepository, MikroBillingSummaryRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryBillingSummaryRepository,
        mikro: MikroBillingSummaryRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InvoiceSeriesInvoiceNumbers,
    { provide: INVOICE_NUMBER_ALLOCATOR, useExisting: InvoiceSeriesInvoiceNumbers },
    MailerInvoiceNotifier,
    { provide: INVOICE_NOTIFIER, useExisting: MailerInvoiceNotifier },
    InvoiceIssuanceService,
    ListInvoicesUseCase,
    GetInvoiceUseCase,
    ListPaymentsUseCase,
    GetPaymentUseCase,
    GetBillingSummaryUseCase,
    GetInstallationPriceUseCase,
    UpdateInstallationPriceUseCase,
    InMemoryInstallerRepository,
    MikroInstallerRepository,
    {
      provide: INSTALLER_REPOSITORY,
      inject: [InMemoryInstallerRepository, MikroInstallerRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryInstallerRepository,
        mikro: MikroInstallerRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryInstallationOrderRepository,
    MikroInstallationOrderRepository,
    {
      provide: INSTALLATION_ORDER_REPOSITORY,
      inject: [InMemoryInstallationOrderRepository, MikroInstallationOrderRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryInstallationOrderRepository,
        mikro: MikroInstallationOrderRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryInstallationCompletion,
    MikroInstallationCompletion,
    {
      provide: INSTALLATION_COMPLETION,
      inject: [InMemoryInstallationCompletion, MikroInstallationCompletion, AppConfigService],
      useFactory: (
        inMemory: InMemoryInstallationCompletion,
        mikro: MikroInstallationCompletion,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryInstallationJobReader,
    MikroInstallationJobReader,
    {
      provide: INSTALLATION_JOB_READER,
      inject: [InMemoryInstallationJobReader, MikroInstallationJobReader, AppConfigService],
      useFactory: (
        inMemory: InMemoryInstallationJobReader,
        mikro: MikroInstallationJobReader,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    { provide: JOB_DEVICE_LOOKUP, useClass: FleetJobDeviceLookup },
    { provide: ROAD_ROUTER, useClass: ValhallaRoadRouter },
    { provide: JOB_DEVICE_GUIDES, useClass: SqlJobDeviceGuides },
    { provide: DEVICE_COMMAND_LOG, useClass: SqlDeviceCommandLog },
    { provide: DEVICE_LINK, useClass: FleetDeviceLink },
    DeviceCheckUseCases,
    InstallerDeviceCommandsUseCases,
    AdminDeviceCommandsUseCases,
    AdminTrackerPortsUseCases,
    TrackerPortsService,
    { provide: TRACKER_PORT_STORE, useClass: SqlTrackerPortStore },
    { provide: TRACKER_CONNECTION_STORE, useClass: SqlTrackerConnectionStore },
    TrackerConnectionsService,
    ChecklistAutoTicker,
    ServerDetailsAlert,
    SqlModelSetupValuesStore,
    ModelSetupValuesService,
    InstallationFollowUpSweep,
    { provide: INSTALLER_PHOTO_STORAGE, useClass: ObjectStorageInstallerPhotos },
    { provide: INSTALLATION_EVIDENCE_STORAGE, useClass: ObjectStorageInstallationEvidence },
    { provide: INSTALLER_TICKET_FILES, useClass: ObjectStorageInstallerTicketFiles },
    InMemoryJobIssueRecorder,
    MikroJobIssueRecorder,
    InMemoryJobHistory,
    MikroJobHistory,
    {
      provide: JOB_HISTORY,
      inject: [InMemoryJobHistory, MikroJobHistory, AppConfigService],
      useFactory: (inMemory: InMemoryJobHistory, mikro: MikroJobHistory, config: AppConfigService) =>
        (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    {
      provide: JOB_ISSUE_RECORDER,
      inject: [InMemoryJobIssueRecorder, MikroJobIssueRecorder, AppConfigService],
      useFactory: (
        inMemory: InMemoryJobIssueRecorder,
        mikro: MikroJobIssueRecorder,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    { provide: INSTALLATION_FLEET, useClass: FleetInstallationAdapter },
    InMemoryInstallerNotificationRepository,
    MikroInstallerNotificationRepository,
    {
      provide: INSTALLER_NOTIFICATION_REPOSITORY,
      inject: [InMemoryInstallerNotificationRepository, MikroInstallerNotificationRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryInstallerNotificationRepository,
        mikro: MikroInstallerNotificationRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InstallerNotifier,
    InstallerNotificationsUseCases,
    NotifyDeviceVerificationUseCase,
    NotifyCustomerDeviceLiveUseCase,
    InstalledSimRegistrar,
    DeviceVerificationListener,
    InstallerAssignmentService,
    IssueSetupLinkUseCase,
    ScheduleInstallationUseCase,
    SweepInstallationOrdersUseCase,
    InstallationSweepScheduler,
    InstallationVerificationSweep,
    InstallerLoginUseCase,
    ManageInstallersUseCases,
    ManageInstallationOrdersUseCases,
    InstallerJobsUseCases,
    InstallerProfileUseCases,
    ChangeInstallerPasswordUseCase,
    InstallerPreferencesUseCases,
    InstallerJobActionsUseCases,
    InstallerJobRouteUseCase,
    RejectJobOfferUseCase,
    InstallerJobRecordsUseCases,
    InstallerDeviceScopeUseCase,
    InstallerSupportUseCases,
    ReportJobIssueUseCase,
    AdminJobChangesUseCases,
    InstallerTicketContextService,
    { provide: INSTALLER_ACCOUNTS, useClass: InstallerAccountsAdapter },
    FleetConnectivityVerification,
    {
      provide: CONNECTIVITY_VERIFICATION,
      useExisting: FleetConnectivityVerification,
    },
    GetInstallationStatusUseCase,
    ConfirmInstallationUseCase,
    SubmitInstallationFeedbackUseCase,
    CancelInstallationUseCase,
    InMemoryOnboardingPaymentRepository,
    MikroOnboardingPaymentRepository,
    {
      provide: ONBOARDING_PAYMENT_REPOSITORY,
      inject: [
        InMemoryOnboardingPaymentRepository,
        MikroOnboardingPaymentRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryOnboardingPaymentRepository,
        mikro: MikroOnboardingPaymentRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    GetApplicationOrderUseCase,
    CreateApplicationPaymentUseCase,
    VerifyApplicationPaymentUseCase,
    CompleteApplicationPaymentUseCase,
    ConfirmApplicationPaymentUseCase,
    SetBillingEmailUseCase,
    GetOnboardingApplicationTimelineUseCase,
    PlanFeaturesBootstrapService,
    InMemoryIndemnityAgreementRepository,
    MikroIndemnityAgreementRepository,
    {
      provide: INDEMNITY_AGREEMENT_REPOSITORY,
      inject: [
        InMemoryIndemnityAgreementRepository,
        MikroIndemnityAgreementRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryIndemnityAgreementRepository,
        mikro: MikroIndemnityAgreementRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InMemoryIdentityClaimRepository,
    MikroIdentityClaimRepository,
    MikroOrganizationNameRegistry,
    {
      provide: ORGANIZATION_NAME_REGISTRY,
      inject: [MikroOrganizationNameRegistry, AppConfigService],
      useFactory: (mikro: MikroOrganizationNameRegistry, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? new InMemoryOrganizationNameRegistry() : mikro,
    },
    {
      provide: IDENTITY_CLAIM_REPOSITORY,
      inject: [
        InMemoryIdentityClaimRepository,
        MikroIdentityClaimRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryIdentityClaimRepository,
        mikro: MikroIdentityClaimRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    GetIndemnityTemplateUseCase,
    PdfSignedAgreementRenderer,
    {
      provide: SIGNED_AGREEMENT_RENDERER,
      useExisting: PdfSignedAgreementRenderer,
    },
    SignIndemnityAgreementUseCase,
    ResumeOnboardingApplicationUseCase,
    AbandonedApplicationSweepService,
    CompleteProvisioningUseCase,
    OnboardingProvisioningService,
    ApplicationDeviceAllocationService,
    ApplicationDeviceAllocationLedger,
    DeviceAllocationSweepService,
    OnboardingStageSweepService,
    UnpaidOnboardingSweepService,
    OnboardingVerificationSweepService,
    ReviewOnboardingPaymentMismatchUseCase,
    RefundOnboardingPaymentUseCase,
    ApplicationPaymentNoticeService,
    RefundSettlementService,
    RefundReconciliationService,
    RefundReconciliationSweep,
    PaymentNoticeRetrySweep,
    ResendPaymentLinkUseCase,
    ResendChangesRequestedLinkUseCase,
    InMemoryVerificationResultRepository,
    MikroVerificationResultRepository,
    {
      provide: VERIFICATION_RESULT_REPOSITORY,
      inject: [
        InMemoryVerificationResultRepository,
        MikroVerificationResultRepository,
        AppConfigService,
      ],
      useFactory: (
        inMemory: InMemoryVerificationResultRepository,
        mikro: MikroVerificationResultRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    OnboardingKycListener,
    InMemoryOwnerOperatorIdCheckRepository,
    SqlOwnerOperatorIdCheckRepository,
    {
      provide: OWNER_OPERATOR_ID_CHECK_REPOSITORY,
      inject: [InMemoryOwnerOperatorIdCheckRepository, SqlOwnerOperatorIdCheckRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryOwnerOperatorIdCheckRepository,
        sql: SqlOwnerOperatorIdCheckRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : sql),
    },
    OwnerOperatorIdCheckService,
    OwnerOperatorIdChecksAdmin,
    OwnerOperatorLivenessUseCases,
    InMemoryOnboardingVehicleCheckRepository,
    SqlOnboardingVehicleCheckRepository,
    {
      provide: VEHICLE_CHECK_REPOSITORY,
      inject: [InMemoryOnboardingVehicleCheckRepository, SqlOnboardingVehicleCheckRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryOnboardingVehicleCheckRepository,
        sql: SqlOnboardingVehicleCheckRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : sql),
    },
    OnboardingVehicleCheckService,
    TenantVehicleReader,
    TenantVehiclePapersService,
    IndemnityTemplateBootstrapService,
    AddApplicationVehicleUseCase,
    UpdateApplicationVehicleUseCase,
    RemoveApplicationVehicleUseCase,
    ImportApplicationVehiclesUseCase,
    RequestApplicationDevicesUseCase,
    OnboardingDeviceInventoryService,
    { provide: FLEET_DEVICE_COUNTS, useClass: HttpFleetDeviceCountsAdapter },
    RemoveApplicationDeviceRequestUseCase,
    MailerOnboardingAdminNotifier,
    {
      provide: ONBOARDING_ADMIN_NOTIFIER,
      useExisting: MailerOnboardingAdminNotifier,
    },
    MailerOnboardingDecisionNotifier,
    {
      provide: ONBOARDING_DECISION_NOTIFIER,
      useExisting: MailerOnboardingDecisionNotifier,
    },
    NotificationSendClient,
    MailerOnboardingVerificationNotifier,
    {
      provide: ONBOARDING_VERIFICATION_NOTIFIER,
      useExisting: MailerOnboardingVerificationNotifier,
    },
    SendOnboardingVerificationCodeUseCase,
    ConfirmOnboardingVerificationCodeUseCase,
    SubmitOnboardingApplicationUseCase,
    GetOnboardingApplicationStatusUseCase,
    ListOnboardingApplicationsUseCase,
    GetOnboardingReviewSummaryUseCase,
    GetOnboardingApplicationForReviewUseCase,
    GetOnboardingApplicationDocumentLinkUseCase,
    ReviewOnboardingApplicationDocumentUseCase,
    ApproveOnboardingApplicationUseCase,
    RejectOnboardingApplicationUseCase,
    RequestOnboardingApplicationChangesUseCase,
    ResendOnboardingSetupLinkUseCase,
    UploadOnboardingApplicationDocumentUseCase,
    DeleteOnboardingApplicationDocumentUseCase,
    GetOnboardingApplicationUseCase,
    UpdateOnboardingApplicationUseCase,
    InMemoryOnboardingApplicationRepository,
    MikroOnboardingApplicationRepository,
    MikroTakenEmailSource,
    { provide: TAKEN_EMAIL_SOURCE, useExisting: MikroTakenEmailSource },
    {
      provide: EMAIL_BITSET,
      inject: [REDIS_CLIENT],
      useFactory: (redis: unknown) => (redis ? new RedisEmailBitset(redis as BitRedis) : null),
    },
    EmailBloomService,
    CheckEmailAvailabilityUseCase,
    { provide: InMemoryPickupLocationRepository, useFactory: () => new InMemoryPickupLocationRepository() },
    MikroPickupLocationRepository,
    {
      provide: PICKUP_LOCATION_REPOSITORY,
      inject: [InMemoryPickupLocationRepository, MikroPickupLocationRepository, AppConfigService],
      useFactory: (inMemory: PickupLocationRepository, mikro: PickupLocationRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    ListPickupLocationsUseCase,
    SetApplicationFulfilmentUseCase,
    SubmitContactEnquiryUseCase,
    {
      provide: ONBOARDING_APPLICATION_REPOSITORY,
      inject: [InMemoryOnboardingApplicationRepository, MikroOnboardingApplicationRepository, AppConfigService],
      useFactory: (inMemory: InMemoryOnboardingApplicationRepository, mikro: MikroOnboardingApplicationRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // Onboarding use cases
    PaymentEventService,
    GetOnboardingPlansUseCase,
    LowBalanceNotifierService,
    PlatformTopUpWalletUseCase,
    UpdateWalletCreditSettingsUseCase,
    ListTenantWalletsUseCase,
    ListCrossTenantLedgerUseCase,
    ExportTenantWalletsUseCase,
    ExportCrossTenantLedgerUseCase,
    CreatePaymentIntentUseCase,
    ActivateSubscriptionUseCase,
    SubscribePaymentEventsUseCase,
    SubmitEnterpriseEnquiryUseCase,
    GetSubscriptionCapsUseCase,
    GetBusinessInfoUseCase,
    SaveBusinessInfoUseCase,
    ListKycDocumentsUseCase,
    GetOnboardingStatusUseCase,
    SaveKycDocumentUseCase,
    ListKycReviewQueueUseCase,
    ApproveKycDocumentUseCase,
    RejectKycDocumentUseCase,
    DeleteKycDocumentUseCase,
    SaveFeatureTogglesUseCase,
    CompleteOnboardingUseCase,
    // Bundle carrier repository
    InMemoryBundleCarrierRepository,
    MikroBundleCarrierRepository,
    {
      provide: BUNDLE_CARRIER_REPOSITORY,
      inject: [InMemoryBundleCarrierRepository, MikroBundleCarrierRepository, AppConfigService],
      useFactory: (inMemory: InMemoryBundleCarrierRepository, mikro: MikroBundleCarrierRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // Bundle catalog repository
    InMemoryBundleCatalogRepository,
    MikroBundleCatalogRepository,
    {
      provide: BUNDLE_CATALOG_REPOSITORY,
      inject: [InMemoryBundleCatalogRepository, MikroBundleCatalogRepository, AppConfigService],
      useFactory: (inMemory: InMemoryBundleCatalogRepository, mikro: MikroBundleCatalogRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // MTN M2M catalogue and price sync
    MtnM2mClient,
    MtnBundleCatalogSyncService,
    MtnBundleCatalogSweepService,
    SyncMtnBundleCatalogUseCase,
    // Tenant wallet repository
    InMemoryTenantWalletRepository,
    MikroTenantWalletRepository,
    {
      provide: TENANT_WALLET_REPOSITORY,
      inject: [InMemoryTenantWalletRepository, MikroTenantWalletRepository, AppConfigService],
      useFactory: (inMemory: InMemoryTenantWalletRepository, mikro: MikroTenantWalletRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // Wallet top-up repository
    InMemoryWalletTopUpRepository,
    MikroWalletTopUpRepository,
    {
      provide: WALLET_TOP_UP_REPOSITORY,
      inject: [InMemoryWalletTopUpRepository, MikroWalletTopUpRepository, AppConfigService],
      useFactory: (inMemory: InMemoryWalletTopUpRepository, mikro: MikroWalletTopUpRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // Spending limit repository
    InMemorySpendingLimitRepository,
    MikroSpendingLimitRepository,
    {
      provide: SPENDING_LIMIT_REPOSITORY,
      inject: [InMemorySpendingLimitRepository, MikroSpendingLimitRepository, AppConfigService],
      useFactory: (inMemory: InMemorySpendingLimitRepository, mikro: MikroSpendingLimitRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // Auto top-up repository
    InMemoryAutoTopUpRepository,
    MikroAutoTopUpRepository,
    {
      provide: AUTO_TOP_UP_REPOSITORY,
      inject: [InMemoryAutoTopUpRepository, MikroAutoTopUpRepository, AppConfigService],
      useFactory: (inMemory: InMemoryAutoTopUpRepository, mikro: MikroAutoTopUpRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // Bundle allocation repository
    InMemoryBundleAllocationRepository,
    MikroBundleAllocationRepository,
    {
      provide: BUNDLE_ALLOCATION_REPOSITORY,
      inject: [InMemoryBundleAllocationRepository, MikroBundleAllocationRepository, AppConfigService],
      useFactory: (inMemory: InMemoryBundleAllocationRepository, mikro: MikroBundleAllocationRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // Bundle transaction repository
    InMemoryBundleTransactionRepository,
    MikroBundleTransactionRepository,
    {
      provide: BUNDLE_TRANSACTION_REPOSITORY,
      inject: [InMemoryBundleTransactionRepository, MikroBundleTransactionRepository, AppConfigService],
      useFactory: (inMemory: InMemoryBundleTransactionRepository, mikro: MikroBundleTransactionRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    // Device mapping file repository
    InMemoryDeviceMappingFileRepository,
    MikroDeviceMappingFileRepository,
    {
      provide: DEVICE_MAPPING_FILE_REPOSITORY,
      inject: [InMemoryDeviceMappingFileRepository, MikroDeviceMappingFileRepository, AppConfigService],
      useFactory: (inMemory: InMemoryDeviceMappingFileRepository, mikro: MikroDeviceMappingFileRepository, config: AppConfigService) =>
        config.persistence.backend === 'in-memory' ? inMemory : mikro,
    },
    GetDeviceMappingTemplateUseCase,
    UploadDeviceMappingCsvUseCase,
    // Carrier / bundle catalog
    ListCarriersUseCase,
    CreateSystemCarrierUseCase,
    UpdateSystemCarrierUseCase,
    ListBundleCatalogUseCase,
    ListSystemBundleCatalogUseCase,
    CreateSystemBundleUseCase,
    UpdateSystemBundleUseCase,
    DeleteSystemBundleUseCase,
    GetSystemBundleAdoptionUseCase,
    // Data bundle dashboard
    GetBundleSummaryUseCase,
    GetWalletBalanceUseCase,
    InMemoryInvoiceNumberRepository,
    MikroInvoiceNumberRepository,
    {
      provide: INVOICE_NUMBER_REPOSITORY,
      inject: [InMemoryInvoiceNumberRepository, MikroInvoiceNumberRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryInvoiceNumberRepository,
        mikro: MikroInvoiceNumberRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    InvoiceNumberService,
    InMemoryWalletLedgerRepository,
    MikroWalletLedgerRepository,
    {
      provide: WALLET_LEDGER_REPOSITORY,
      inject: [InMemoryWalletLedgerRepository, MikroWalletLedgerRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryWalletLedgerRepository,
        mikro: MikroWalletLedgerRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    ListWalletLedgerUseCase,
    InMemoryTransactionHistoryRepository,
    MikroTransactionHistoryRepository,
    {
      provide: TRANSACTION_HISTORY_REPOSITORY,
      inject: [InMemoryTransactionHistoryRepository, MikroTransactionHistoryRepository, AppConfigService],
      useFactory: (
        inMemory: InMemoryTransactionHistoryRepository,
        mikro: MikroTransactionHistoryRepository,
        config: AppConfigService,
      ) => (config.persistence.backend === 'in-memory' ? inMemory : mikro),
    },
    ListTransactionHistoryUseCase,
    SpendingLimitService,
    TopupWalletUseCase,
    SettleWalletTopUpUseCase,
    WalletTopUpReconcileService,
    GetSpendingLimitUseCase,
    SaveSpendingLimitUseCase,
    DisableSpendingLimitUseCase,
    GetAutoTopupUseCase,
    SaveAutoTopupUseCase,
    DisableAutoTopupUseCase,
    ListBundleAllocationsUseCase,
    GetBundleAllocationUseCase,
    ExportBundleAllocationsUseCase,
    AllocateBundleUseCase,
    ListBundleTransactionsUseCase,
    ExportBundleTransactionsUseCase,
    GetSpendTrendUseCase,
    GetSpendBreakdownUseCase,
    GetCommunicationsRatesUseCase,
    EstimateUsageUseCase,
    GetCommunicationsSpendBreakdownUseCase,
    GetCommunicationsSpendTrendUseCase,
    GetCarrierDistributionUseCase,
    GetSubscriptionUsageUseCase,
    ListBundleRatesUseCase,
    ExportBundleRatesUseCase,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Everything, including the unauthenticated routes: an audit entry written
    // during a login attempt wants the caller's address as much as one written
    // afterwards.
    consumer.apply(RequestContextMiddleware).forRoutes('{*splat}');
  }
}
