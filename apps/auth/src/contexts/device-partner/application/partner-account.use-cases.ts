import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PermissionKey } from '@shared/access';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { Role } from '@shared/rbac';
import { ChangeSystemPasswordUseCase, TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { changedDisplayPreferences, displayPreferencesOf } from '@auth/installation/domain/installer-preferences';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import { INSTALLATION_JOB_CONTEXT } from '@auth/installation/domain/installer-support';
import { INSTALLATION_ORDER_REPOSITORY, type InstallationOrderRepository } from '@auth/installation/domain/installation-order.repository';
import { ManageInstallationOrdersUseCases } from '@auth/installation/application/use-cases/manage-installation-orders.use-cases';
import { SUPPORT_TICKET_REPOSITORY, ticketDisplayId, type SupportTicketRepository } from '@auth/support/domain/support-ticket.repository';
import { SUPPORT_MESSAGE_REPOSITORY, type SupportMessageRepository } from '@auth/support/domain/support-message.repository';
import { AccessResolver } from '../../../access-resolver';
import { ActivityLogService } from '../../../activity-log.service';
import {
  PARTNER_NOTIFICATION_PREFERENCES, SESSION_TIMEOUT_MINUTES, type PartnerNotificationPreference, type StoredDevicePartner,
} from '../domain/device-partner';
import { TenantNotificationPublisher } from '../../../tenant-notification.publisher';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { deviceRequestNoticeMessage, requestsForPartner } from '../domain/device-request-notice';
import { PartnerPortalUseCases } from './partner-portal.use-cases';
import { requirePartner } from './partner-caller';

type Preferences = Record<PartnerNotificationPreference, boolean>;
type Notice = { id: string; type: string; preference: PartnerNotificationPreference; title: string; message: string; href: string; at: Date };

const WINDOW_DAYS = 90;
const MAX_NOTICES = 200;
const MAX_READ_IDS = 300;
const DIGEST_ITEMS = 20;

export function preferencesOf(stored: Partial<Preferences> | undefined): Preferences {
  return Object.fromEntries(PARTNER_NOTIFICATION_PREFERENCES.map((key) => [key, stored?.[key] ?? true])) as Preferences;
}

/** The partner's account settings: password, session timeout and notification preferences, and the bell built from them. */
@Injectable()
export class PartnerAccountUseCases {
  private readonly logger = new Logger(PartnerAccountUseCases.name);

  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(ChangeSystemPasswordUseCase) private readonly passwords: ChangeSystemPasswordUseCase,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(PartnerPortalUseCases) private readonly portal: PartnerPortalUseCases,
    @Inject(ManageInstallationOrdersUseCases) private readonly orders: ManageInstallationOrdersUseCases,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orderRepo: InstallationOrderRepository,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository,
    @Inject(SUPPORT_MESSAGE_REPOSITORY) private readonly messages: SupportMessageRepository,
    @Inject(TenantNotificationPublisher) private readonly publisher: TenantNotificationPublisher,
  ) {}

  /** Every other session ends; the answer is a fresh token pair. A wrong current password is "Invalid credentials". */
  async changePassword(token: string, change: { currentPassword: string; newPassword: string }) {
    const caller = await this.caller(token, 'installer.profile.manage', true);
    const session = await this.passwords.execute({ accessToken: token, ...change }, [Role.DEVICE_PARTNER]);
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: 'installer.device_partner.password_changed', entityType: 'user', entityId: caller.userId,
      summary: 'Device partner password changed', actorId: caller.userId, actorRole: Role.DEVICE_PARTNER, actorEmail: caller.email,
      metadata: { partnerId: caller.partner.id },
    }).catch((error: Error) => this.logger.warn(`activity_log_record_failed:partner_password:${error.message}`));
    return session;
  }

  async security(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    return { sessionTimeoutMinutes: partner.profile.sessionTimeoutMinutes ?? 60 };
  }

  async updateSecurity(token: string, input: { sessionTimeoutMinutes?: unknown }) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    const minutes = Number(input.sessionTimeoutMinutes);
    if (!(SESSION_TIMEOUT_MINUTES as readonly number[]).includes(minutes)) {
      throw new OnboardingValidationError('sessionTimeoutMinutes', `sessionTimeoutMinutes must be one of: ${SESSION_TIMEOUT_MINUTES.join(', ')}`);
    }
    await this.repo.savePartner({ ...partner, profile: { ...partner.profile, sessionTimeoutMinutes: minutes }, updatedAt: new Date() });
    return { sessionTimeoutMinutes: minutes };
  }

  async notificationPreferences(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    return preferencesOf(partner.profile.notificationPreferences);
  }

  async updateNotificationPreferences(token: string, input: Record<string, unknown>) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    const keys = Object.keys(input ?? {});
    const unknown = keys.filter((k) => !(PARTNER_NOTIFICATION_PREFERENCES as readonly string[]).includes(k));
    if (unknown.length) throw new OnboardingValidationError('body', `Unknown preferences: ${unknown.join(', ')}`);
    if (!keys.length) throw new OnboardingValidationError('body', 'Nothing to change');
    for (const k of keys) if (typeof input[k] !== 'boolean') throw new OnboardingValidationError(k, `${k} must be true or false`);
    const next = { ...preferencesOf(partner.profile.notificationPreferences), ...(input as Partial<Preferences>) };
    await this.repo.savePartner({ ...partner, profile: { ...partner.profile, notificationPreferences: next }, updatedAt: new Date() });
    return next;
  }

  async displayPreferences(token: string) {
    const { partner } = await this.caller(token, 'installer.profile.read', true);
    const { timezone, language } = displayPreferencesOf(partner.profile.displayPreferences ?? null);
    return { timezone, language };
  }

  async updateDisplayPreferences(token: string, input: { timezone?: unknown; language?: unknown }) {
    const { partner } = await this.caller(token, 'installer.profile.manage', true);
    const { timezone, language } = changedDisplayPreferences(partner.profile.displayPreferences ?? null, { timezone: input.timezone, language: input.language });
    await this.repo.savePartner({ ...partner, profile: { ...partner.profile, displayPreferences: { timezone, language } }, updatedAt: new Date() });
    return { timezone, language };
  }

  /**
   * The bell: events of the last 90 days the partner chose to hear about, newest first. Built from the records
   * themselves, so nothing is lost if the partner was away; read state is kept on the partner.
   */
  async notifications(token: string, query: { unread?: boolean; page?: number; limit?: number }) {
    const caller = await this.caller(token, 'installer.jobs.read');
    const prefs = preferencesOf(caller.partner.profile.notificationPreferences);
    const reads = caller.partner.profile.notificationReads ?? { before: null, ids: [] };
    const readIds = new Set(reads.ids);
    const before = reads.before ? new Date(reads.before) : null;
    const isRead = (n: Notice) => (before !== null && n.at <= before) || readIds.has(n.id);
    const all = prefs.inPlatform ? (await this.notices(caller.partner, caller.userId)).filter((n) => prefs[n.preference]) : [];
    const unread = all.filter((n) => !isRead(n)).length;
    const listed = query.unread ? all.filter((n) => !isRead(n)) : all;
    const page = Math.max(1, Math.floor(query.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit ?? 20)));
    return {
      items: listed.slice((page - 1) * limit, page * limit).map((n) => ({
        id: n.id, type: n.type, title: n.title, message: n.message, href: n.href, createdAt: n.at.toISOString(), read: isRead(n),
      })),
      total: listed.length, unread, page, limit,
    };
  }

  async markRead(token: string, id: string) {
    const { partner } = await this.caller(token, 'installer.jobs.read');
    const reads = partner.profile.notificationReads ?? { before: null, ids: [] };
    const ids = [id, ...reads.ids.filter((r) => r !== id)].slice(0, MAX_READ_IDS);
    await this.repo.savePartner({ ...partner, profile: { ...partner.profile, notificationReads: { ...reads, ids } }, updatedAt: new Date() });
    return { read: true };
  }

  async markAllRead(token: string) {
    const { partner } = await this.caller(token, 'installer.jobs.read');
    await this.repo.savePartner({
      ...partner, profile: { ...partner.profile, notificationReads: { before: new Date().toISOString(), ids: [] } }, updatedAt: new Date(),
    });
    return { read: true };
  }

  /**
   * One email listing the partner's chosen notifications that arrived since the last digest. The first run for
   * a partner only sets the mark, so nobody gets three months of history at once.
   */
  async sendDigest(partner: StoredDevicePartner, now: Date = new Date()): Promise<number> {
    const prefs = preferencesOf(partner.profile.notificationPreferences);
    const mark = partner.profile.notificationsEmailedAt ? new Date(partner.profile.notificationsEmailedAt) : null;
    const fresh = prefs.email && mark && partner.userId
      ? (await this.notices(partner, partner.userId)).filter((n) => prefs[n.preference] && n.at > mark && n.at <= now)
      : [];
    if (fresh.length) {
      const lines = fresh.slice(0, DIGEST_ITEMS).map((n) => `- ${n.title}: ${n.message}`);
      if (fresh.length > DIGEST_ITEMS) lines.push(`- and ${fresh.length - DIGEST_ITEMS} more in the portal`);
      await this.publisher.publish({
        tenantId: SYSTEM_TENANT_ID, notificationType: 'device_partner_digest', channel: 'email', recipient: partner.email,
        content: `${fresh.length === 1 ? 'A new notification' : `${fresh.length} new notifications`} on your partner portal\n\n${lines.join('\n')}`,
      });
    }
    const latest = await this.repo.partner('id', partner.id);
    if (latest) await this.repo.savePartner({ ...latest, profile: { ...latest.profile, notificationsEmailedAt: now.toISOString() } });
    return fresh.length;
  }

  private async notices(partner: StoredDevicePartner, userId: string): Promise<Notice[]> {
    const caller = { partner, userId };
    const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const [dashboard, models, stock, requests, created, completed, attention, verified, partnerTickets] = await Promise.all([
      this.portal.dashboardOf(partner),
      this.repo.models({ partnerId: caller.partner.id }),
      this.repo.stockByModel(caller.partner.id),
      this.repo.waitingDeviceRequests(since),
      this.orders.listForPartner(caller.partner.id, { createdFrom: day(since), sort: 'newest', limit: 50 }),
      this.orders.listForPartner(caller.partner.id, { statuses: ['completed'], completedFrom: day(since), sort: 'completion', limit: 50 }),
      this.orders.listForPartner(caller.partner.id, { statuses: ['overdue', 'issue_reported', 'unassigned'], sort: 'newest', limit: 50 }),
      this.repo.sql<{ id: string; name: string; at: string }>(`select i.id::text id, trim(i.first_name || ' ' || i.last_name) name, k.verified_at at
        from installers i join kyc_records k on k.subject_type = 'installer' and k.subject_id = i.id::text
        where i.partner_id = ? and k.status = 'verified' and k.verified_at > ?`, [caller.partner.id, since]),
      this.tickets.findForReporter({ type: 'device_partner', id: caller.partner.id }, {}, { page: 1, limit: 50 }),
    ]);
    const out: Notice[] = [];
    const push = (n: Notice) => { if (n.at >= since) out.push(n); };
    for (const m of models) {
      if (m.reviewedAt && m.status !== 'waiting') {
        push({
          id: `model:${m.id}:${m.reviewedAt.getTime()}`, type: m.status === 'approved' ? 'model_approved' : 'model_rejected', preference: 'modelDecisions',
          title: m.status === 'approved' ? 'Device model approved' : 'Device model rejected',
          message: `${m.manufacturer} ${m.model}${m.status === 'rejected' && m.rejectionReason ? `: ${m.rejectionReason}` : ''}`,
          href: '/inventory?view=models', at: m.reviewedAt,
        });
      }
    }
    const inStock = new Set(stock.filter((s) => s.available > 0).map((s) => s.model_id));
    for (const r of requestsForPartner(requests, models.filter((m) => m.status === 'approved' && inStock.has(m.id)))) {
      push({ id: `device_request:${r.id}`, type: 'device_request', preference: 'deviceRequests', title: `New device request ${r.referenceNumber}`,
        message: deviceRequestNoticeMessage(r), href: '/devices/requests', at: r.createdAt });
    }
    for (const a of dashboard.alerts.filter((x) => x.type !== 'model_rejected')) {
      push({
        id: `${a.type}:${a.modelId ?? 'all'}:${a.createdAt}`, type: a.type, preference: a.type === 'waitlist' ? 'stockWaitlist' : 'lowStock',
        title: a.type === 'waitlist' ? 'Customers are waiting for stock' : 'Out of stock', message: a.message,
        href: a.type === 'waitlist' ? '/inventory?view=waitlist' : '/inventory?view=stock', at: new Date(a.createdAt),
      });
    }
    for (const j of created.items) {
      push({ id: `job_created:${j.id}`, type: 'installation_created', preference: 'newInstallations', title: 'New installation',
        message: `${j.jobNumber} for ${j.customer || 'a customer'} on ${j.scheduledDate}`, href: '/installations', at: new Date(j.createdAt) });
    }
    for (const j of completed.items) {
      if (j.completedAt) {
        push({ id: `job_completed:${j.id}`, type: 'installation_completed', preference: 'installationsCompleted', title: 'Installation completed',
          message: `${j.jobNumber} for ${j.customer || 'a customer'}`, href: '/installations?tab=installations', at: new Date(j.completedAt) });
      }
    }
    const issues = await this.tickets.findByRelatedOrders(attention.items.filter((j) => j.status === 'issue_reported').map((j) => j.id), INSTALLATION_JOB_CONTEXT);
    for (const j of attention.items) {
      if (j.status === 'issue_reported') {
        const ticket = issues.find((t) => t.relatedOrderId === j.id);
        push({ id: `job_issue:${j.id}:${ticket?.id ?? ''}`, type: 'installation_issue', preference: 'installationIssues', title: 'Issue reported',
          message: `${j.jobNumber}${ticket ? ` (${ticketDisplayId(ticket.ticketNumber)}): ${ticket.subject}. ${ticket.description}` : ''}`, href: '/installations',
          at: ticket?.createdAt ?? new Date(j.createdAt) });
      } else {
        push({ id: `job_attention:${j.id}:${j.status}`, type: 'installation_attention', preference: 'requiresAttention',
          title: j.status === 'overdue' ? 'Installation overdue' : 'Installation has no installer',
          message: `${j.jobNumber} for ${j.customer || 'a customer'} on ${j.scheduledDate}`, href: '/installations?tab=waitlist',
          at: new Date(j.status === 'overdue' ? j.scheduledUntil : j.createdAt) });
      }
    }
    for (const v of verified) {
      push({ id: `installer_verified:${v.id}`, type: 'installer_verified', preference: 'installerVerification', title: 'Installer verified',
        message: `${v.name} completed verification`, href: '/installations?tab=installers', at: new Date(v.at) });
    }
    const rejections = await this.orderRepo.findOfferRejections(created.items.map((j) => j.id));
    const names = new Map((rejections.length
      ? await this.repo.sql<{ id: string; name: string }>(`select id::text id, trim(first_name || ' ' || last_name) name from installers where id in (?)`,
        [[...new Set(rejections.map((r) => r.installerId))]])
      : []).map((row) => [row.id, row.name]));
    for (const r of rejections) {
      const job = created.items.find((j) => j.id === r.orderId);
      push({ id: `offer_rejected:${r.orderId}:${r.installerId}`, type: 'offer_rejected', preference: 'offerResponses', title: 'Installation offer declined',
        message: `${names.get(r.installerId) ?? 'An installer'} declined ${job?.jobNumber ?? 'an installation'}${r.reason ? `: ${r.reason}` : ''}`,
        href: '/installations', at: r.rejectedAt });
    }
    const threads = await Promise.all(partnerTickets.items.map((t) => this.messages.findByTicketId(t.id)));
    partnerTickets.items.forEach((t, i) => {
      const ref = ticketDisplayId(t.ticketNumber);
      for (const m of threads[i].filter((x) => !x.isInternal && x.senderId !== caller.userId)) {
        push({ id: `ticket_reply:${m.id}`, type: 'support_reply', preference: 'support', title: 'Support replied', message: `${ref}: ${t.subject}`, href: '/support', at: m.createdAt });
      }
      const closedAt = t.closedAt ?? t.resolvedAt;
      if (closedAt) {
        push({ id: `ticket_closed:${t.id}:${closedAt.getTime()}`, type: 'support_closed', preference: 'support',
          title: t.closedAt ? 'Ticket closed' : 'Ticket resolved', message: `${ref}: ${t.subject}`, href: '/support', at: closedAt });
      }
    });
    return out.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, MAX_NOTICES);
  }

  private caller(token: string, permission: PermissionKey, setup = false) {
    return requirePartner({ tokens: this.tokens, access: this.access, users: this.users, repo: this.repo }, token, permission, setup);
  }
}
