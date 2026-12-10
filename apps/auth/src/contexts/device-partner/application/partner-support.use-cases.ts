import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import type { UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import { ticketDescription, INSTALLER_TICKET_STATUS_LABELS } from '@auth/installation/domain/installer-support';
import { INSTALLER_TICKET_FILES, type InstallerTicketFiles } from '@auth/installation/domain/ports/installer-ticket-files.port';
import { InstallationJobNotFoundError } from '@auth/installation/domain/installation-job.errors';
import { INSTALLATION_ORDER_REPOSITORY, type InstallationOrderRepository } from '@auth/installation/domain/installation-order.repository';
import { ManageInstallationOrdersUseCases } from '@auth/installation/application/use-cases/manage-installation-orders.use-cases';
import { lagosDayBounds } from '@shared/devices';
import { calendarDay } from '@auth/installation/application/use-cases/installer-jobs.use-cases';
import { pageOf } from '@auth/installation/application/use-cases/support/paging';
import {
  reporterReply, storeTicketFiles, threadView, ticketHistory,
} from '@auth/installation/application/use-cases/support/system-ticket-thread';
import { TICKET_FILE_SCANNER, type TicketFileScanner } from '@auth/support/domain/ports/ticket-file-scanner.port';
import {
  SUPPORT_TICKET_PRIORITIES, SUPPORT_TICKET_REPOSITORY, ticketDisplayId,
  type StoredSupportTicket, type SupportTicketChannel, type SupportTicketRepository, type TicketReporter,
} from '@auth/support/domain/support-ticket.repository';
import { SUPPORT_TICKET_ATTACHMENT_REPOSITORY, type SupportTicketAttachmentRepository } from '@auth/support/domain/support-ticket-attachment.repository';
import { SUPPORT_MESSAGE_REPOSITORY, type SupportMessageRepository } from '@auth/support/domain/support-message.repository';
import { SupportTicketNotifierService } from '@auth/support/application/services/support-ticket-notifier.service';
import { AccessResolver } from '../../../access-resolver';
import { ActivityLogService } from '../../../activity-log.service';
import { DevicePartnerRepository } from '../infrastructure/device-partner.repository';
import { requirePartner, type PartnerCaller } from './partner-caller';

/** The categories on the partner's Report an Issue screen, stored as the ticket's category. */
export const PARTNER_SUPPORT_CATEGORIES: Record<string, { label: string; channel: SupportTicketChannel }> = {
  models_approval: { label: 'Device Models & Approval', channel: 'device' },
  stock_inventory: { label: 'Stock & Inventory', channel: 'device' },
  installers_installations: { label: 'Installers & Installations', channel: 'other' },
  sim_connectivity: { label: 'SIM & Connectivity', channel: 'sim' },
  billing: { label: 'Billing & Payments', channel: 'billing' },
  partner_account: { label: 'Partner Account', channel: 'other' },
  other: { label: 'Other', channel: 'other' },
};

export type CreatePartnerTicketCommand = {
  title?: unknown; description?: unknown; category?: unknown; issueType?: unknown; priority?: unknown; installationId?: unknown;
};
export type ListPartnerTicketsQuery = {
  status?: string; category?: string; priority?: string; search?: string; createdFrom?: string; createdTo?: string; page?: number; limit?: number;
};

const fail = (field: string, message: string): never => {
  throw new OnboardingValidationError(field, message);
};
const list = (field: string, value: string | undefined, allowed: readonly string[]) => {
  const items = (value ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  const unknown = items.filter((v) => !allowed.includes(v));
  if (unknown.length) fail(field, `${field} must be among: ${allowed.join(', ')}`);
  return items.length ? items.join(',') : undefined;
};

/** The device partner's tickets with the platform support desk, under the system tenant like installer tickets. */
@Injectable()
export class PartnerSupportUseCases {
  constructor(
    @Inject(DevicePartnerRepository) private readonly repo: DevicePartnerRepository,
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AccessResolver) private readonly access: AccessResolver,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository,
    @Inject(SUPPORT_TICKET_ATTACHMENT_REPOSITORY) private readonly attachments: SupportTicketAttachmentRepository,
    @Inject(SUPPORT_MESSAGE_REPOSITORY) private readonly messages: SupportMessageRepository,
    @Inject(INSTALLER_TICKET_FILES) private readonly files: InstallerTicketFiles,
    @Inject(TICKET_FILE_SCANNER) private readonly scanner: TicketFileScanner,
    @Inject(SupportTicketNotifierService) private readonly notifier: SupportTicketNotifierService,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(ManageInstallationOrdersUseCases) private readonly orders: ManageInstallationOrdersUseCases,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orderRepo: InstallationOrderRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async create(token: string, command: CreatePartnerTicketCommand, now = new Date()) {
    const caller = await this.caller(token, 'installer.support.manage');
    const categoryKey = String(command.category ?? '');
    const category = PARTNER_SUPPORT_CATEGORIES[categoryKey] ?? fail('category', `category must be one of: ${Object.keys(PARTNER_SUPPORT_CATEGORIES).join(', ')}`);
    const title = String(command.title ?? '').replace(/\s+/g, ' ').trim();
    if (title.length < 3 || title.length > 120) fail('title', 'title must be between 3 and 120 characters');
    const priority = String(command.priority ?? '');
    if (!(SUPPORT_TICKET_PRIORITIES as readonly string[]).includes(priority)) fail('priority', `priority must be one of: ${SUPPORT_TICKET_PRIORITIES.join(', ')}`);
    const issueType = command.issueType ? String(command.issueType).trim().slice(0, 64) || null : null;
    const job = command.installationId ? await this.ownJob(caller, String(command.installationId)) : null;
    const ticket: StoredSupportTicket = {
      id: randomUUID(), ticketNumber: await this.tickets.nextTicketNumber(), tenantId: SYSTEM_TENANT_ID,
      reporterType: 'device_partner', reporterId: caller.partner.id, relatedTenantId: job?.tenantId ?? null, relatedOrderId: job?.id ?? null,
      issueCode: issueType, callbackPhone: caller.partner.phoneNumber, category: categoryKey, subject: title,
      description: ticketDescription(command.description), status: 'open', priority, channel: category.channel, otherChannel: null,
      contextType: 'none', contextId: null, contextSnapshot: null, escalatedTo: null, escalatedReferenceId: null, escalationNotes: null,
      escalatedAt: null, escalatedBy: null, assignedTo: null, createdBy: caller.userId, resolvedAt: null, closedAt: null, createdAt: now, updatedAt: now,
    };
    await this.tickets.save(ticket);
    await this.notifier.notifyRaised(SYSTEM_TENANT_ID, ticket.id, { reporter_type: 'device_partner', related_order_id: ticket.relatedOrderId });
    await this.activity.record({
      tenantId: SYSTEM_TENANT_ID, service: 'auth', action: 'installer.device_partner.support_ticket.created', entityType: 'support_ticket',
      entityId: ticket.id, summary: `${ticket.subject} raised by device partner ${caller.partner.companyName}`,
      actorId: caller.userId, actorRole: 'DEVICE_PARTNER', actorEmail: caller.email, metadata: { ticketNumber: ticket.ticketNumber, partnerId: caller.partner.id },
    });
    return this.detailOf(caller, ticket);
  }

  async list(token: string, query: ListPartnerTicketsQuery) {
    const caller = await this.caller(token, 'installer.support.read');
    const { page, limit } = pageOf(query);
    const filters = {
      status: list('status', query.status, Object.keys(INSTALLER_TICKET_STATUS_LABELS)),
      category: list('category', query.category, Object.keys(PARTNER_SUPPORT_CATEGORIES)),
      priority: list('priority', query.priority, SUPPORT_TICKET_PRIORITIES),
      search: query.search,
      createdFrom: query.createdFrom ? lagosDayBounds(calendarDay('createdFrom', query.createdFrom)).start : undefined,
      createdBefore: query.createdTo ? lagosDayBounds(calendarDay('createdTo', query.createdTo)).end : undefined,
    };
    const [byStatus, found] = await Promise.all([
      this.tickets.countByStatusForReporter(this.reporter(caller)),
      this.tickets.findForReporter(this.reporter(caller), filters, { page, limit }),
    ]);
    const count = (status: string) => byStatus[status] ?? 0;
    const orders = await this.jobNumbers(found.items);
    return {
      counts: {
        total: Object.values(byStatus).reduce((n, c) => n + c, 0),
        open: count('open'), in_progress: count('in_progress'), waiting_on_tenant: count('waiting_on_tenant'),
        escalated: count('escalated'), resolved: count('resolved'), closed: count('closed'),
      },
      items: found.items.map((t) => this.item(t, orders)),
      page, limit, total: found.total,
    };
  }

  async detail(token: string, id: string) {
    const caller = await this.caller(token, 'installer.support.read');
    return this.detailOf(caller, await this.ownTicket(caller, id));
  }

  async attach(token: string, id: string, files: UploadedDocumentFile[] = [], messageId?: string) {
    const caller = await this.caller(token, 'installer.support.manage');
    const ticket = await this.ownTicket(caller, id);
    if (!files.length) fail('files', 'Attach at least one file');
    if (messageId && !(await this.messages.findByTicketId(ticket.id)).some((m) => m.id === messageId && m.senderId === caller.userId)) {
      throw new InstallationJobNotFoundError('Message not found');
    }
    await storeTicketFiles(this.fileDeps(), {
      folder: `partners/${caller.partner.id}`, ticketId: ticket.id, messageId: messageId ?? null, uploadedBy: caller.userId, files, now: new Date(),
    });
    return this.detailOf(caller, ticket);
  }

  async reply(token: string, id: string, body: unknown) {
    const caller = await this.caller(token, 'installer.support.manage');
    const ticket = await this.ownTicket(caller, id);
    const now = new Date();
    await this.messages.save(reporterReply(ticket, { userId: caller.userId, name: caller.partner.companyName, role: 'DEVICE_PARTNER' }, body, now));
    const status = ticket.status === 'waiting_on_tenant' ? 'open' : ticket.status;
    const next = { ...ticket, status, updatedAt: now };
    await this.tickets.save(next);
    await this.notifier.notifyCustomerReplied(SYSTEM_TENANT_ID, ticket.id, status);
    return this.detailOf(caller, next);
  }

  async attachmentLink(token: string, id: string, attachmentId: string) {
    const caller = await this.caller(token, 'installer.support.read');
    const ticket = await this.ownTicket(caller, id);
    const attachment = (await this.attachments.findByTicketId(ticket.id)).find((a) => a.id === attachmentId);
    if (!attachment) throw new InstallationJobNotFoundError('Attachment not found');
    return { id: attachment.id, fileName: attachment.filename, size: attachment.sizeBytes, mimeType: attachment.contentType, url: await this.files.downloadUrl(attachment.key) };
  }

  private item(t: StoredSupportTicket, orders: Map<string, string>) {
    return {
      id: t.id, displayId: ticketDisplayId(t.ticketNumber), title: t.subject, description: t.description,
      category: t.category, categoryLabel: PARTNER_SUPPORT_CATEGORIES[t.category]?.label ?? t.category, issueType: t.issueCode,
      priority: t.priority, status: t.status, statusLabel: INSTALLER_TICKET_STATUS_LABELS[t.status] ?? t.status,
      installation: t.relatedOrderId ? { id: t.relatedOrderId, jobNumber: orders.get(t.relatedOrderId) ?? null } : null,
      createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
    };
  }

  private async detailOf(caller: PartnerCaller, ticket: StoredSupportTicket) {
    const [messages, attachments, orders] = await Promise.all([
      this.messages.findByTicketId(ticket.id), this.attachments.findByTicketId(ticket.id), this.jobNumbers([ticket]),
    ]);
    return {
      ...this.item(ticket, orders),
      attachments: attachments.filter((a) => !a.messageId).map((a) => ({ id: a.id, fileName: a.filename, size: a.sizeBytes, mimeType: a.contentType })),
      messages: threadView(messages, caller.userId, attachments),
      history: ticketHistory(ticket, messages, caller.userId),
    };
  }

  private async jobNumbers(tickets: StoredSupportTicket[]) {
    const ids = [...new Set(tickets.flatMap((t) => (t.relatedOrderId ? [t.relatedOrderId] : [])))];
    const found = await Promise.all(ids.map((id) => this.orderRepo.findById(id)));
    return new Map(found.flatMap((o) => (o ? [[o.id, o.orderNumber] as const] : [])));
  }

  /** A job the partner can see: routed to it or held by one of its installers. */
  private async ownJob(caller: PartnerCaller, id: string) {
    await this.orders.detailForPartner(caller.partner.id, id);
    const order = await this.orderRepo.findById(id);
    if (!order) throw new InstallationJobNotFoundError();
    return order;
  }

  private async ownTicket(caller: PartnerCaller, id: string) {
    const ticket = await this.tickets.findById(id);
    if (!ticket || ticket.reporterType !== 'device_partner' || ticket.reporterId !== caller.partner.id) {
      throw new InstallationJobNotFoundError('Ticket not found');
    }
    return ticket;
  }

  private reporter(caller: PartnerCaller): TicketReporter {
    return { type: 'device_partner', id: caller.partner.id };
  }

  private fileDeps() {
    return { files: this.files, scanner: this.scanner, attachments: this.attachments, scanRequired: this.config.fleet.documentScanRequired };
  }

  private caller(token: string, permission: 'installer.support.read' | 'installer.support.manage') {
    return requirePartner({ tokens: this.tokens, access: this.access, users: this.users, repo: this.repo }, token, permission);
  }
}
