import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { lagosDayBounds } from '@shared/devices';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';
import type { UploadedDocumentFile } from '@auth/onboarding/domain/onboarding-document-file';
import { TICKET_FILE_SCANNER, type TicketFileScanner } from '@auth/support/domain/ports/ticket-file-scanner.port';
import { SUPPORT_MESSAGE_REPOSITORY, type SupportMessageRepository } from '@auth/support/domain/support-message.repository';
import { SUPPORT_TICKET_PRIORITIES } from '@auth/support/domain/support-ticket.repository';
import { TOKEN_SERVICE } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import { validateNigerianPhone } from '@auth/onboarding/domain/onboarding-application.validation';
import {
  INSTALLER_SUPPORT_CATEGORIES,
  INSTALLER_TICKET_STATUS_LABELS,
  installerIssueCode,
  installerTicketCategory,
  installerTicketPriority,
  installerTicketTitle,
  otherCategoryName,
  ticketDescription,
} from '@auth/installation/domain/installer-support';
import {
  INSTALLATION_ORDER_REPOSITORY,
  type InstallationOrderRepository,
  type StoredInstallationOrder,
} from '@auth/installation/domain/installation-order.repository';
import {
  INSTALLER_REPOSITORY,
  type InstallerRepository,
  type StoredInstaller,
} from '@auth/installation/domain/installer.repository';
import { InstallationJobNotFoundError } from '@auth/installation/domain/installation-job.errors';
import {
  INSTALLER_TICKET_FILES,
  type InstallerTicketFiles,
} from '@auth/installation/domain/ports/installer-ticket-files.port';
import {
  SUPPORT_TICKET_REPOSITORY,
  type StoredSupportTicket,
  type SupportTicketFilters,
  type SupportTicketRepository,
  type TicketReporter,
} from '@auth/support/domain/support-ticket.repository';
import {
  SUPPORT_TICKET_ATTACHMENT_REPOSITORY,
  type SupportTicketAttachmentRepository,
} from '@auth/support/domain/support-ticket-attachment.repository';
import { ActivityLogService } from '../../../../activity-log.service';
import { SupportTicketNotifierService } from '@auth/support/application/services/support-ticket-notifier.service';
import { currentInstaller } from './support/current-installer';
import { pageOf } from './support/paging';
import { announceInstallerTicket, installerTicket } from './support/installer-ticket';
import { toInstallerTicketDetail, toInstallerTicketItem } from './support/installer-ticket.views';
import { reporterReply, storeTicketFiles, threadView, ticketHistory } from './support/system-ticket-thread';
import { calendarDay } from './installer-jobs.use-cases';

export type CreateInstallerTicketCommand = {
  category: unknown;
  issueCode?: unknown;
  title?: unknown;
  otherCategory?: unknown;
  relatedJobId?: string | null;
  priority: unknown;
  description: unknown;
  callbackPhone: unknown;
};

export type ListInstallerTicketsQuery = Pick<SupportTicketFilters, 'status' | 'category' | 'priority' | 'search'> & {
  /** YYYY-MM-DD Lagos days, inclusive. */
  createdFrom?: string;
  createdTo?: string;
  page?: number;
  limit?: number;
};

/** A comma list where every value must be allowed. */
function anyOf(field: string, value: string | undefined, allowed: readonly string[]): string | undefined {
  const items = (value ?? '').split(',').map((v) => v.trim()).filter(Boolean);
  const unknown = items.filter((v) => !allowed.includes(v));
  if (unknown.length) throw new OnboardingValidationError(field, `${field} must be among: ${allowed.join(', ')}`);
  return items.length ? items.join(',') : undefined;
}

function reporterOf(installer: StoredInstaller): TicketReporter {
  return { type: 'installer', id: installer.id };
}

function summaryCounts(byStatus: Record<string, number>) {
  const count = (...statuses: string[]) => statuses.reduce((sum, status) => sum + (byStatus[status] ?? 0), 0);
  return {
    total: Object.values(byStatus).reduce((sum, n) => sum + n, 0),
    open: count('open'),
    inProgress: count('in_progress'),
    escalated: count('escalated'),
    waitingOnTenant: count('waiting_on_tenant'),
    resolved: count('resolved'),
    /** Resolved and closed together. */
    closed: count('resolved', 'closed'),
  };
}

/** The installer raises tickets, reads and replies to their own; status belongs to the support desk. */
@Injectable()
export class InstallerSupportUseCases {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(INSTALLER_REPOSITORY) private readonly installers: InstallerRepository,
    @Inject(INSTALLATION_ORDER_REPOSITORY) private readonly orders: InstallationOrderRepository,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository,
    @Inject(SUPPORT_TICKET_ATTACHMENT_REPOSITORY) private readonly attachments: SupportTicketAttachmentRepository,
    @Inject(INSTALLER_TICKET_FILES) private readonly files: InstallerTicketFiles,
    @Inject(SupportTicketNotifierService) private readonly notifier: SupportTicketNotifierService,
    @Inject(ActivityLogService) private readonly activity: ActivityLogService,
    @Inject(SUPPORT_MESSAGE_REPOSITORY) private readonly messages: SupportMessageRepository,
    @Inject(TICKET_FILE_SCANNER) private readonly scanner: TicketFileScanner,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async create(accessToken: string, command: CreateInstallerTicketCommand, now: Date = new Date()) {
    const installer = await this.installer(accessToken);
    const category = installerTicketCategory(command.category);
    const chip = installerIssueCode(category, command.issueCode);
    const title = installerTicketTitle(command.title);
    const otherCategory = otherCategoryName(category, command.otherCategory);
    const priority = installerTicketPriority(command.priority);
    const description = ticketDescription(command.description);
    const callbackPhone = validateNigerianPhone(command.callbackPhone, 'callbackPhone');
    const job = command.relatedJobId ? await this.ownJob(installer, command.relatedJobId) : null;

    const ticket = installerTicket({
      id: randomUUID(),
      ticketNumber: await this.tickets.nextTicketNumber(),
      installer, category, chip, title, otherCategory, priority, description, callbackPhone, job, aboutJob: false, now,
    });
    await this.tickets.save(ticket);
    await announceInstallerTicket({ activity: this.activity, notifier: this.notifier }, installer, ticket, 'installer.support_ticket.created');
    return this.detailOf(installer, ticket);
  }

  async list(accessToken: string, query: ListInstallerTicketsQuery) {
    const installer = await this.installer(accessToken);
    const { page, limit } = pageOf(query);
    const filters = {
      status: anyOf('status', query.status, Object.keys(INSTALLER_TICKET_STATUS_LABELS)),
      category: anyOf('category', query.category, Object.keys(INSTALLER_SUPPORT_CATEGORIES)),
      priority: anyOf('priority', query.priority, SUPPORT_TICKET_PRIORITIES),
      search: query.search,
      createdFrom: query.createdFrom ? lagosDayBounds(calendarDay('createdFrom', query.createdFrom)).start : undefined,
      createdBefore: query.createdTo ? lagosDayBounds(calendarDay('createdTo', query.createdTo)).end : undefined,
    };
    const [byStatus, found] = await Promise.all([
      this.tickets.countByStatusForReporter(reporterOf(installer)),
      this.tickets.findForReporter(reporterOf(installer), filters, { page, limit }),
    ]);
    return {
      counts: summaryCounts(byStatus),
      items: found.items.map((ticket) => toInstallerTicketItem(ticket, installer.fullName)),
      page,
      limit,
      total: found.total,
    };
  }

  async detail(accessToken: string, ticketId: string) {
    const installer = await this.installer(accessToken);
    return this.detailOf(installer, await this.ownTicket(installer, ticketId));
  }

  /** Files on the ticket, or on one of the installer's own replies with messageId. */
  async attach(accessToken: string, ticketId: string, files: UploadedDocumentFile[] = [], messageId?: string) {
    const installer = await this.installer(accessToken);
    const ticket = await this.ownTicket(installer, ticketId);
    if (!files.length) throw new OnboardingValidationError('files', 'Attach at least one file');
    const author = installer.userId ?? installer.id;
    if (messageId && !(await this.messages.findByTicketId(ticket.id)).some((m) => m.id === messageId && m.senderId === author)) {
      throw new InstallationJobNotFoundError('Message not found');
    }
    await storeTicketFiles(
      { files: this.files, scanner: this.scanner, attachments: this.attachments, scanRequired: this.config.fleet.documentScanRequired },
      { folder: `installers/${installer.id}`, ticketId: ticket.id, messageId: messageId ?? null, uploadedBy: author, files, now: new Date() },
    );
    return this.detailOf(installer, ticket);
  }

  /** A reply to the desk; a ticket waiting on the installer goes back to open. */
  async reply(accessToken: string, ticketId: string, body: unknown, now: Date = new Date()) {
    const installer = await this.installer(accessToken);
    const ticket = await this.ownTicket(installer, ticketId);
    await this.messages.save(reporterReply(ticket, { userId: installer.userId ?? installer.id, name: installer.fullName, role: 'INSTALLER' }, body, now));
    const next = { ...ticket, status: ticket.status === 'waiting_on_tenant' ? 'open' : ticket.status, updatedAt: now };
    await this.tickets.save(next);
    await this.notifier.notifyCustomerReplied(SYSTEM_TENANT_ID, ticket.id, next.status);
    return this.detailOf(installer, next);
  }

  async attachmentLink(accessToken: string, ticketId: string, attachmentId: string) {
    const installer = await this.installer(accessToken);
    const ticket = await this.ownTicket(installer, ticketId);
    const attachment = (await this.attachments.findByTicketId(ticket.id)).find((a) => a.id === attachmentId);
    if (!attachment) throw new InstallationJobNotFoundError('Attachment not found');
    return {
      id: attachment.id,
      fileName: attachment.filename,
      size: attachment.sizeBytes,
      mimeType: attachment.contentType,
      url: await this.files.downloadUrl(attachment.key),
    };
  }

  private installer(accessToken: string): Promise<StoredInstaller> {
    return currentInstaller({ tokens: this.tokens, installers: this.installers }, accessToken);
  }

  private async ownJob(installer: StoredInstaller, jobId: string): Promise<StoredInstallationOrder> {
    const order = await this.orders.findById(jobId);
    if (!order || order.installerId !== installer.id) throw new InstallationJobNotFoundError();
    return order;
  }

  private async ownTicket(installer: StoredInstaller, ticketId: string): Promise<StoredSupportTicket> {
    const ticket = await this.tickets.findById(ticketId);
    if (!ticket || ticket.reporterType !== 'installer' || ticket.reporterId !== installer.id) {
      throw new InstallationJobNotFoundError('Ticket not found');
    }
    return ticket;
  }

  private async detailOf(installer: StoredInstaller, ticket: StoredSupportTicket) {
    const [relatedJob, attachments, messages] = await Promise.all([
      ticket.relatedOrderId ? this.orders.findById(ticket.relatedOrderId) : null,
      this.attachments.findByTicketId(ticket.id),
      this.messages.findByTicketId(ticket.id),
    ]);
    const author = installer.userId ?? installer.id;
    return toInstallerTicketDetail({
      ticket, reporter: installer.fullName, relatedJob, attachments,
      messages: threadView(messages, author, attachments), history: ticketHistory(ticket, messages, author),
    });
  }
}
