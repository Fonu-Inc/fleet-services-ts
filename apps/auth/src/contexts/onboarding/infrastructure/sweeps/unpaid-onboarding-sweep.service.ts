import {
  ORGANIZATION_NAME_REGISTRY,
  type OrganizationNameRegistry,
} from '@auth/onboarding/domain/organization-name-registry';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { errorMessage, orFallback } from '@shared/errors';
import { runIfLockFree } from '@shared/db';
import { sweepSafely } from '@shared/observability';
import { ObjectStorageService } from '@shared/object-storage';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import {
  INVITE_REPOSITORY,
  ORGANIZATION_SETTINGS_REPOSITORY,
  USER_REPOSITORY,
} from '@auth/session';
import type { InviteRepository } from '@auth/session/domain/ports/invite-repository.port';
import type { OrganizationSettingsRepository } from '@auth/session/domain/ports/organization-settings.repository.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import {
  IDENTITY_CLAIM_REPOSITORY,
  type IdentityClaimRepository,
} from '@auth/onboarding/domain/identity-claim.repository';
import {
  ONBOARDING_APPLICATION_REPOSITORY,
  type OnboardingApplicationRepository,
  type StoredOnboardingApplication,
} from '@auth/onboarding/domain/onboarding-application.repository';
import { ApplicationPaymentNoticeService } from '@auth/onboarding/application/services/application-payment-notice.service';
import {
  TENANT_ONBOARDING_REPOSITORY,
  type TenantOnboardingRepository,
} from '../../../../tenant-onboarding.repository';
import { SqlUnpaidOnboardingQueries } from '../persistence/sql-unpaid-onboarding.queries';
import { FleetFactsService } from '../../../../fleet-facts.service';
import { PlatformAlertPublisher } from '../../../../platform-alert.publisher';

const DAY_MS = 24 * 60 * 60 * 1000;
export const UNPAID_REMINDER_DAYS = 5;
export const UNPAID_REMOVAL_DAYS = 7;
const SWEEP_INTERVAL_MS = DAY_MS;
const FIRST_SWEEP_DELAY_MS = 20 * 60 * 1000;
const BATCH_SIZE = 100;
export const UNPAID_ONBOARDING_SWEEP_LOCK_ID = 8_246_113_070_034;

export type UnpaidStep = 'remind' | 'remove' | null;

/**
 * The reminder goes out on day 5 after payment opened. Removal waits for day 7
 * and for at least two days after the reminder, so a reminder that went out
 * late still gives the full notice.
 */
export function unpaidStep(paymentOpenedAt: Date, reminderSentAt: Date | null, now: Date): UnpaidStep {
  const age = now.getTime() - paymentOpenedAt.getTime();
  if (!reminderSentAt) return age >= UNPAID_REMINDER_DAYS * DAY_MS ? 'remind' : null;
  const notice = (UNPAID_REMOVAL_DAYS - UNPAID_REMINDER_DAYS) * DAY_MS;
  return age >= UNPAID_REMOVAL_DAYS * DAY_MS && now.getTime() - reminderSentAt.getTime() >= notice ? 'remove' : null;
}

export function removalDateFor(paymentOpenedAt: Date, reminderAt: Date): Date {
  const notice = (UNPAID_REMOVAL_DAYS - UNPAID_REMINDER_DAYS) * DAY_MS;
  return new Date(Math.max(paymentOpenedAt.getTime() + UNPAID_REMOVAL_DAYS * DAY_MS, reminderAt.getTime() + notice));
}

/**
 * Removes accounts created at approval whose onboarding was never paid for.
 *
 * Approval creates the tenant and sets devices aside before any money moves.
 * Without this, an applicant who walks away holds stock and a company name
 * forever. The application row stays, closed as rejected, so staff can see
 * what happened; the tenant, its settings, uploaded files and held devices go.
 * Applicants waiting on the device waitlist are not on the clock.
 */
@Injectable()
export class UnpaidOnboardingSweepService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(UnpaidOnboardingSweepService.name);
  private timer: NodeJS.Timeout | null = null;
  private firstRun: NodeJS.Timeout | null = null;
  private running = false;
  private readonly queries: SqlUnpaidOnboardingQueries;

  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(ONBOARDING_APPLICATION_REPOSITORY) private readonly applications: OnboardingApplicationRepository,
    @Inject(ApplicationPaymentNoticeService) private readonly notices: ApplicationPaymentNoticeService,
    @Inject(FleetFactsService) private readonly fleet: FleetFactsService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(INVITE_REPOSITORY) private readonly invites: InviteRepository,
    @Inject(ORGANIZATION_SETTINGS_REPOSITORY) private readonly organizations: OrganizationSettingsRepository,
    @Inject(TENANT_ONBOARDING_REPOSITORY) private readonly tenantOnboarding: TenantOnboardingRepository,
    @Inject(IDENTITY_CLAIM_REPOSITORY) private readonly identityClaims: IdentityClaimRepository,
    @Inject(ObjectStorageService) private readonly storage: ObjectStorageService,
    @Inject(PlatformAlertPublisher) private readonly alerts: PlatformAlertPublisher,
    @Inject(ORGANIZATION_NAME_REGISTRY) private readonly organizationNames?: OrganizationNameRegistry,
  ) {
    this.queries = new SqlUnpaidOnboardingQueries(config);
  }

  onApplicationBootstrap(): void {
    if (this.config.persistence.backend !== 'mikro-orm') return;
    const run = () => sweepSafely(this.logger, 'unpaid_onboarding', () => this.run());
    this.firstRun = setTimeout(run, FIRST_SWEEP_DELAY_MS);
    this.timer = setInterval(run, SWEEP_INTERVAL_MS);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstRun) clearTimeout(this.firstRun);
  }

  async run(now: Date = new Date()): Promise<{ reminded: number; removed: number }> {
    if (this.running) return { reminded: 0, removed: 0 };
    this.running = true;
    try {
      const orm = await getAuthOrm(this.config.db);
      const result = await runIfLockFree(orm, UNPAID_ONBOARDING_SWEEP_LOCK_ID, () => this.sweep(now));
      return result.acquired ? result.value : { reminded: 0, removed: 0 };
    } finally {
      this.running = false;
    }
  }

  private async sweep(now: Date): Promise<{ reminded: number; removed: number }> {
    let reminded = 0;
    let removed = 0;
    for (const candidate of await this.queries.candidates(BATCH_SIZE)) {
      const openedAt = new Date(candidate.opened_at);
      const reminderAt = candidate.reminder_sent_at ? new Date(candidate.reminder_sent_at) : null;
      const step = unpaidStep(openedAt, reminderAt, now);
      if (step === 'remind' && (await this.remind(candidate.id, openedAt, now))) reminded += 1;
      if (step === 'remove' && (await this.remove(candidate.id, now))) removed += 1;
    }
    if (reminded > 0 || removed > 0) this.logger.log(`unpaid_onboarding_sweep:reminded=${reminded}:removed=${removed}`);
    return { reminded, removed };
  }

  private async remind(applicationId: string, openedAt: Date, now: Date): Promise<boolean> {
    const removalDate = removalDateFor(openedAt, now).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Africa/Lagos',
    });
    if (!(await this.notices.unpaidRemovalWarning(applicationId, removalDate))) return false;
    await this.queries.markReminderSent(applicationId, now);
    return true;
  }

  private async remove(applicationId: string, now: Date): Promise<boolean> {
    const application = await this.applications.findById(applicationId);
    if (!application?.tenantId || application.status !== 'approved' || application.stage !== 'payment') return false;
    const tenantId = application.tenantId;

    return orFallback(() => this.removeAccount(application, tenantId, now), false, (error) =>
      this.logger.warn(`unpaid_onboarding_remove_failed:${application.reference}:${errorMessage(error)}`),
    );
  }

  private async removeAccount(application: StoredOnboardingApplication, tenantId: string, now: Date): Promise<boolean> {
    const applicationId = application.id;
    if ((await this.users.findAllByTenant(tenantId)).length > 0) {
      await this.raise(application, 'The account already has users, so it was not removed automatically.');
      return false;
    }
    const devices = await this.fleet.returnDevicesToStock(tenantId);
    if (devices.remaining > 0) {
      await this.raise(application, `${devices.remaining} device(s) could not be returned to stock, so the account was not removed.`);
      return false;
    }
    // Checked again right before removal: a payment may have landed since the batch was read.
    if (!(await this.queries.stillUnpaid(applicationId))) return false;

    await this.eraseDocuments(application);
    await Promise.all([
      this.invites.deleteByTenantId(tenantId),
      this.organizations.deleteByTenantId(tenantId),
      this.tenantOnboarding.deleteByTenantId(tenantId),
      this.identityClaims.deleteForApplication(applicationId),
      this.organizationNames?.release({ kind: 'tenant', id: tenantId }),
    ]);
    await this.queries.deleteTenantTrials(tenantId);
    await this.applications.save({
      ...application,
      status: 'rejected',
      decisionReason: `Removed automatically: onboarding payment was not made within ${UNPAID_REMOVAL_DAYS} days of approval.`,
      reviewedBy: 'system',
      reviewedAt: now,
      updatedAt: now,
    });
    this.logger.log(`unpaid_onboarding_removed:${application.reference}:${tenantId}:devices=${devices.returned}`);
    return true;
  }

  /** Files first, rows second, as the abandoned-application sweep does: a row without its file can still be found again. */
  private async eraseDocuments(application: StoredOnboardingApplication): Promise<void> {
    const documents = await this.applications.findDocumentsByApplicationId(application.id);
    for (const document of documents) {
      await this.storage.deleteObject(document.fileKey, 'private');
      await this.applications.deleteDocument(document.id);
    }
  }

  private async raise(application: StoredOnboardingApplication, detail: string): Promise<void> {
    await this.alerts.raise({
      alertType: 'installation_issues',
      severity: 'medium',
      subject: `Unpaid onboarding needs a manual close (${application.reference})`,
      body: `${application.organizationName} did not pay within ${UNPAID_REMOVAL_DAYS} days of approval. ${detail}`,
      context: { applicationId: application.id, reference: application.reference, tenantId: application.tenantId },
    });
  }
}
