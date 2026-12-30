import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { RELEASABLE_JOB_STATUSES, releaseOrder } from '@auth/installation/domain/installation-order';
import type { StoredInstallationOrder } from '@auth/installation/domain/installation-order.repository';
import { InstallerAssignmentService } from '../services/installer-assignment.service';
import { InstallerNotifier, assignedNotice } from '../services/installer-notifier.service';
import type { PermissionKey } from '@shared/access';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { AppConfigService } from '@shared/config';
import { Role } from '@shared/rbac';
import {
  AUTH_NOTIFIER,
  EmailTakenError,
  ID_GENERATOR,
  INVITE_REPOSITORY,
  SESSION_STORE,
  TOKEN_SERVICE,
  USER_REPOSITORY,
} from '@auth/session';
import type { AuthNotifier } from '@auth/session/domain/ports/auth-notifier.port';
import type { IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import type { InviteRepository } from '@auth/session/domain/ports/invite-repository.port';
import type { SessionStore } from '@auth/session/domain/ports/session-store.port';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { OnboardingValidationError, validateNigerianPhone } from '@auth/onboarding/domain/onboarding-application.validation';
import {
  DEFAULT_MAX_ACTIVE_JOBS,
  installerFullName,
  InstallerNotFoundError,
  InstallerStateError,
  type InstallerCapability,
  type InstallerStatus,
} from '@auth/installation/domain/installer';
import {
  INSTALLER_REPOSITORY,
  type InstallerFilters,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
} from '@auth/installation/domain/installation-order.repository';
import {
  EMPTY_INSTALLER_PROFILE,
  INSTALLER_PROFILES,
  type InstallerProfile,
  type InstallerProfiles,
} from '@auth/installation/domain/ports/installer-profiles.port';
import {
  INSTALLER_REPORT_REASONS,
  INSTALLER_REPORTS,
  type InstallerReportReason,
  type InstallerReports,
} from '@auth/installation/domain/ports/installer-reports.port';
import { AccessResolver } from '../../../../access-resolver';
import { ActivityLogService } from '../../../../activity-log.service';
import {
  editedInstaller,
  installerEmail,
  newInstallerDetails,
  personName,
  tallyJobs,
  toInstallerView,
  type InstallerDetailsInput,
} from './support/installer-admin.support';
import { requireStaff, type Staff } from './support/platform-staff';
import { InviteGate } from '../../../../invite-gate';
import { INSTALLER_PHOTO_STORAGE, type InstallerPhotoStorage } from '@auth/installation/domain/ports/installer-photo-storage.port';

const INVITE_TTL_MS = 72 * 60 * 60 * 1000;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export type ListInstallersQuery = Omit<InstallerFilters, 'capacity'> & { page?: number; limit?: number };
export type CreateInstallerInput = InstallerDetailsInput & { email?: unknown };
export type ReportInstallerInput = { reason?: unknown; details?: unknown };
export type ListInstallerReportsQuery = { installerId?: string; partnerId?: string; page?: number; limit?: number };

/**
 * The Installers page: add (with invite), edit, suspend, reactivate, resend an invite.
 * Checks the permission itself: the route rule only records until enforcement is on.
 */
const LIST_PHOTO_URL_TTL_SECONDS = 3600;

@Injectable()
export class ManageInstallersUseCases {
  private readonly logger = new Logger(ManageInstallersUseCases.name);

  constructor(
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(INVITE_REPOSITORY) private readonly invites: InviteRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    @Inject(AUTH_NOTIFIER) private readonly notifier: AuthNotifier,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    // Optional only for direct construction in tests; Nest always supplies it.
    @Inject(AppConfigService) private readonly config?: AppConfigService,
    @Optional() @Inject(INSTALLER_PROFILES) private readonly profiles?: InstallerProfiles,
    @Optional() @Inject(INSTALLER_REPORTS) private readonly reports?: InstallerReports,
    @Optional() @Inject(InviteGate) private readonly inviteGate?: InviteGate,
    @Optional() @Inject(INSTALLER_PHOTO_STORAGE) private readonly photos?: InstallerPhotoStorage,
    @Optional() @Inject(InstallerAssignmentService) private readonly assignment?: InstallerAssignmentService,
    @Optional() @Inject(InstallerNotifier) private readonly jobNotices?: InstallerNotifier,
  ) {}

  async list(accessToken: string, query: ListInstallersQuery) {
    await this.staff(accessToken, 'admin.installers.read');
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(query.limit ?? DEFAULT_PAGE_SIZE)));
    const { page: _page, limit: _limit, ...filters } = query;
    const found = await this.installers.list({ ...filters, capacity: this.config?.fleet.installerMaxScheduledJobs }, { page, limit });
    const counts = await this.installers.countByStatus();
    const ids = found.items.map((i) => i.id);
    const [jobs, profiles, photos] = await Promise.all([
      this.orders.countByInstaller(ids).then(tallyJobs),
      this.profilesOf(ids),
      this.photoUrls(found.items),
    ]);
    return {
      summary: {
        total: counts.invited + counts.active + counts.suspended,
        active: counts.active,
        invited: counts.invited,
        suspended: counts.suspended,
      },
      items: found.items.map((installer) => ({
        ...toInstallerView(installer, jobs.get(installer.id), this.capacity(installer.maxActiveJobs)),
        ...(profiles.get(installer.id) ?? EMPTY_INSTALLER_PROFILE),
        photoUrl: photos.get(installer.id) ?? null,
      })),
      page,
      limit,
      total: found.total,
    };
  }

  async get(accessToken: string, id: string) {
    await this.staff(accessToken, 'admin.installers.read');
    return this.view(await this.found(id));
  }

  async create(accessToken: string, input: CreateInstallerInput) {
    const staff = await this.staff(accessToken, 'admin.installers.manage');
    return this.inviteAs(staff, input.email, newInstallerDetails(input), null);
  }

  /**
   * A device partner's installers. The partner enters name, contact, capabilities and schedule;
   * the installer fills in their area in their own KYC.
   */
  async listForPartner(partnerId: string, query: ListInstallersQuery) {
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(query.limit ?? DEFAULT_PAGE_SIZE)));
    const found = await this.installers.list({ search: query.search, status: query.status, partnerId }, { page, limit });
    const counts = await this.installers.countByStatus(partnerId);
    const ids = found.items.map((i) => i.id);
    const [jobs, profiles, photos] = await Promise.all([
      this.orders.countByInstaller(ids).then(tallyJobs),
      this.profilesOf(ids),
      this.photoUrls(found.items),
    ]);
    return {
      summary: { total: counts.invited + counts.active + counts.suspended, active: counts.active, invited: counts.invited, suspended: counts.suspended },
      items: found.items.map((installer) => ({
        ...toInstallerView(installer, jobs.get(installer.id), this.capacity(installer.maxActiveJobs)),
        ...(profiles.get(installer.id) ?? EMPTY_INSTALLER_PROFILE),
        photoUrl: photos.get(installer.id) ?? null,
      })),
      page,
      limit,
      total: found.total,
    };
  }

  async inviteForPartner(actor: Staff, partnerId: string, input: CreateInstallerInput, capabilities: InstallerCapability[] = []) {
    const firstName = personName('firstName', input.firstName);
    const lastName = personName('lastName', input.lastName);
    return this.inviteAs(actor, input.email, {
      firstName, lastName, fullName: installerFullName(firstName, lastName),
      phoneNumber: validateNigerianPhone(input.phoneNumber, 'phoneNumber'),
      state: null, city: null, serviceAreas: [], capabilities, maxActiveJobs: DEFAULT_MAX_ACTIVE_JOBS,
    }, partnerId);
  }

  /** Reports the installer to their device partner, who sees it in their portal. */
  async reportToPartner(accessToken: string, id: string, input: ReportInstallerInput) {
    const staff = await this.staff(accessToken, 'admin.installers.manage');
    const installer = await this.found(id);
    if (!installer.partnerId) throw new InstallerStateError('This installer has no device partner to report to');
    if (!(INSTALLER_REPORT_REASONS as readonly unknown[]).includes(input.reason)) {
      throw new OnboardingValidationError('reason', `reason must be one of: ${INSTALLER_REPORT_REASONS.join(', ')}`);
    }
    const details = typeof input.details === 'string' ? input.details.trim().slice(0, 1000) || null : null;
    if (input.reason === 'other' && !details) throw new OnboardingValidationError('details', 'Describe the problem');
    const report = {
      id: this.ids.generate(),
      installerId: installer.id,
      partnerId: installer.partnerId,
      reason: input.reason as InstallerReportReason,
      details,
      reportedBy: { id: staff.id, email: staff.email, role: staff.role },
      createdAt: new Date(),
    };
    await this.reportStore().add(report);
    await this.audit(staff, 'system.installer.reported', 'Installer reported to their device partner', installer);
    return report;
  }

  async listReports(accessToken: string, query: ListInstallerReportsQuery) {
    await this.staff(accessToken, 'admin.installers.read');
    return this.reportsPage(query);
  }

  async listReportsForPartner(partnerId: string, query: Omit<ListInstallerReportsQuery, 'partnerId'>) {
    return this.reportsPage({ ...query, partnerId });
  }

  /** Null when the report is not about one of the partner's installers. */
  async acknowledgeReportForPartner(actor: Staff, partnerId: string, id: string) {
    if (!(await this.reportStore().acknowledge(id, partnerId, actor.id, new Date()))) return null;
    const found = await this.reportStore().list({ id, partnerId, page: 1, limit: 1 });
    return found.items[0] ?? null;
  }

  private async reportsPage(query: ListInstallerReportsQuery) {
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(query.limit ?? DEFAULT_PAGE_SIZE)));
    const found = await this.reportStore().list({ installerId: query.installerId, partnerId: query.partnerId, page, limit });
    return { items: found.items, page, limit, total: found.total };
  }

  private reportStore(): InstallerReports {
    if (!this.reports) throw new InstallerStateError('Installer reports need the database');
    return this.reports;
  }

  async getForPartner(partnerId: string, id: string) {
    return this.view(await this.partnerInstaller(partnerId, id));
  }

  async suspendForPartner(actor: Staff, partnerId: string, id: string) {
    return this.suspendAs(actor, await this.partnerInstaller(partnerId, id));
  }

  async reactivateForPartner(actor: Staff, partnerId: string, id: string) {
    return this.reactivateAs(actor, await this.partnerInstaller(partnerId, id));
  }

  async resendInviteForPartner(actor: Staff, partnerId: string, id: string) {
    return this.resendAs(actor, await this.partnerInstaller(partnerId, id));
  }

  private async partnerInstaller(partnerId: string, id: string): Promise<StoredInstaller> {
    const installer = await this.installers.findById(id);
    if (!installer || installer.partnerId !== partnerId) throw new InstallerNotFoundError();
    return installer;
  }

  private async inviteAs(staff: Staff, rawEmail: unknown, details: ReturnType<typeof newInstallerDetails>, partnerId: string | null) {
    await this.inviteGate?.assertOpen('installers');
    const email = installerEmail(rawEmail);
    await this.assertEmailFree(email);

    const now = new Date();
    const installer: StoredInstaller = {
      id: this.ids.generate(),
      userId: null,
      partnerId,
      code: await this.installers.nextCode(),
      ...details,
      email,
      team: '',
      photoKey: null,
      notificationPreferences: null,
      displayPreferences: null,
      status: 'invited',
      lastActivityAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.installers.save(installer);
    await this.sendInvite(installer, staff.id);
    await this.audit(staff, 'system.installer.created', 'Installer added and invited', installer);
    return this.view(installer);
  }

  async update(accessToken: string, id: string, input: InstallerDetailsInput) {
    const staff = await this.staff(accessToken, 'admin.installers.manage');
    const installer = { ...editedInstaller(await this.found(id), input), updatedAt: new Date() };
    await this.installers.save(installer);
    await this.audit(staff, 'system.installer.updated', 'Installer details updated', installer);
    return this.view(installer);
  }

  /** Ends every session at once; an installer still invited loses the invite. */
  async suspend(accessToken: string, id: string) {
    const staff = await this.staff(accessToken, 'admin.installers.manage');
    return this.suspendAs(staff, await this.found(id));
  }

  private async suspendAs(staff: Staff, installer: StoredInstaller) {
    if (installer.status === 'suspended') throw new InstallerStateError('This installer is already suspended');

    const suspended = await this.saveStatus(installer, 'suspended');
    if (installer.userId) await this.disableAccount(installer.userId);
    else await this.cancelInvite(installer.email);
    await this.audit(staff, 'system.installer.suspended', 'Installer suspended', suspended);
    return { ...(await this.view(suspended)), jobs: await this.handOffJobs(installer.id) };
  }

  /**
   * A suspended installer's jobs that have not started go to the next installer; when nobody is free the partner
   * is told and may pick one by hand. A job already under way, or one that could not be moved, stays for FleetPro support.
   * Each job is handled on its own, so one failure leaves the rest moved.
   */
  private async handOffJobs(installerId: string, now = new Date()) {
    const open = await this.orders.findOpenByInstaller(installerId);
    const job = (o: StoredInstallationOrder) => ({ id: o.id, jobNumber: o.orderNumber, status: o.status });
    const result = {
      reassigned: [] as { id: string; jobNumber: string; installer: { id: string; fullName: string } }[],
      noInstaller: [] as ReturnType<typeof job>[],
      underWay: open.filter((o) => !RELEASABLE_JOB_STATUSES.includes(o.status)).map(job),
      failed: [] as ReturnType<typeof job>[],
    };
    const excluded = new Set([installerId]);
    const assign = this.assignment ? await this.assignment.assigner() : null;
    for (const order of open.filter((o) => RELEASABLE_JOB_STATUSES.includes(o.status))) {
      const released = releaseOrder(order, now);
      try {
        if (!(await this.orders.release(released, { status: order.status, installerId }))) continue;
      } catch (e) {
        this.logger.error(`installer_suspended_release_failed:${order.id}`, e instanceof Error ? e.stack : String(e));
        result.failed.push(job(order));
        continue;
      }
      // Released, it is in the queue: if the step below fails, the assignment sweep offers it again.
      try {
        const next = assign ? await assign(released, now, excluded) : null;
        if (next) {
          result.reassigned.push({ id: order.id, jobNumber: order.orderNumber, installer: { id: next.installer.id, fullName: next.installer.fullName } });
          await this.jobNotices?.notify(assignedNotice(next.order, now), now);
        } else {
          result.noInstaller.push(job(released));
          await this.assignment?.reportUnassigned(released, excluded);
        }
      } catch (e) {
        this.logger.error(`installer_suspended_reassign_failed:${order.id}`, e instanceof Error ? e.stack : String(e));
        if (!result.reassigned.some((r) => r.id === order.id) && !result.noInstaller.some((r) => r.id === order.id)) result.noInstaller.push(job(released));
      }
    }
    if (open.length) {
      this.logger.log(`installer_suspended_jobs:${installerId}:reassigned=${result.reassigned.length}:no_installer=${result.noInstaller.length}:under_way=${result.underWay.length}:failed=${result.failed.length}`);
    }
    return result;
  }

  /** Back to active, or to invited with a fresh invite if it was never accepted. */
  async reactivate(accessToken: string, id: string) {
    const staff = await this.staff(accessToken, 'admin.installers.manage');
    return this.reactivateAs(staff, await this.found(id));
  }

  private async reactivateAs(staff: Staff, installer: StoredInstaller) {
    if (installer.status !== 'suspended') throw new InstallerStateError('Only a suspended installer can be reactivated');

    const reactivated = await this.saveStatus(installer, installer.userId ? 'active' : 'invited');
    if (installer.userId) await this.users.updateAccountStatus(installer.userId, 'enabled');
    else await this.sendInvite(reactivated, staff.id);
    await this.audit(staff, 'system.installer.reactivated', 'Installer reactivated', reactivated);
    return this.view(reactivated);
  }

  async resendInvite(accessToken: string, id: string) {
    const staff = await this.staff(accessToken, 'admin.installers.manage');
    return this.resendAs(staff, await this.found(id));
  }

  private async resendAs(staff: Staff, installer: StoredInstaller) {
    await this.inviteGate?.assertOpen('installers');
    if (installer.status !== 'invited') throw new InstallerStateError('Only an invited installer can be sent a new invite');

    await this.sendInvite(installer, staff.id);
    await this.audit(staff, 'system.installer.invite_resent', 'Installer invite resent', installer);
    return this.view(installer);
  }

  private staff(accessToken: string, permission: PermissionKey): Promise<Staff> {
    return requireStaff({ tokens: this.tokens, access: this.access, users: this.users }, accessToken, permission);
  }

  private async found(id: string): Promise<StoredInstaller> {
    const installer = await this.installers.findById(id);
    if (!installer) throw new InstallerNotFoundError();
    return installer;
  }

  private async view(installer: StoredInstaller) {
    const [jobs, profiles, photos] = await Promise.all([
      this.orders.countByInstaller([installer.id]).then(tallyJobs),
      this.profilesOf([installer.id]),
      this.photoUrls([installer]),
    ]);
    return {
      ...toInstallerView(installer, jobs.get(installer.id), this.capacity(installer.maxActiveJobs)),
      ...(profiles.get(installer.id) ?? EMPTY_INSTALLER_PROFILE),
      photoUrl: photos.get(installer.id) ?? null,
    };
  }

  private async photoUrls(installers: StoredInstaller[]): Promise<Map<string, string>> {
    const photos = this.photos;
    if (!photos) return new Map();
    const signed = await Promise.all(installers.filter((i) => i.photoKey).map(async (i) =>
      [i.id, await photos.url(i.photoKey, LIST_PHOTO_URL_TTL_SECONDS)] as const));
    return new Map(signed.filter((entry): entry is readonly [string, string] => !!entry[1]));
  }

  private profilesOf(ids: string[]): Promise<Map<string, InstallerProfile>> {
    return this.profiles?.profiles(ids) ?? Promise.resolve(new Map());
  }

  private capacity(fallback: number = DEFAULT_MAX_ACTIVE_JOBS): number {
    return this.config?.fleet.installerMaxScheduledJobs ?? fallback;
  }

  private async assertEmailFree(email: string): Promise<void> {
    const [installer, user, invite] = await Promise.all([
      this.installers.findByEmail(email),
      this.users.findByEmail(email, 'installer'),
      this.invites.findByEmail(email, 'installer'),
    ]);
    if (installer || user || invite) throw new EmailTakenError();
  }

  private async saveStatus(installer: StoredInstaller, status: InstallerStatus): Promise<StoredInstaller> {
    const updated = { ...installer, status, updatedAt: new Date() };
    await this.installers.save(updated);
    return updated;
  }

  private async disableAccount(userId: string): Promise<void> {
    await this.users.updateAccountStatus(userId, 'disabled');
    await this.sessions.deleteAllForUser(userId);
  }

  private async cancelInvite(email: string): Promise<void> {
    const invite = await this.invites.findByEmail(email, 'installer');
    if (invite?.role === Role.INSTALLER && invite.status === 'pending') await this.invites.deleteById(invite.id);
  }

  /** Reuses a pending invite under a new token, so only the latest link works. */
  private async sendInvite(installer: StoredInstaller, invitedBy: string): Promise<void> {
    const pending = await this.invites.findByEmail(installer.email, 'installer');
    const now = new Date();
    const invite = {
      id: pending?.role === Role.INSTALLER ? pending.id : this.ids.generate(),
      email: installer.email,
      role: Role.INSTALLER,
      tenantId: SYSTEM_TENANT_ID,
      token: this.ids.generate(),
      invitedBy,
      status: 'pending' as const,
      expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
      createdAt: now,
    };
    await this.invites.save(invite);
    await this.notifier.sendInstallerInviteEmail({ email: invite.email, role: invite.role, inviteToken: invite.token });
  }

  private async audit(staff: Staff, action: string, summary: string, installer: StoredInstaller): Promise<void> {
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID,
      service: 'auth',
      action,
      entityType: 'installer',
      entityId: installer.id,
      summary: `${summary}: ${installer.code}`,
      actorId: staff.id,
      actorRole: staff.role,
      actorEmail: staff.email,
      metadata: { code: installer.code, email: installer.email, status: installer.status },
    });
  }
}
