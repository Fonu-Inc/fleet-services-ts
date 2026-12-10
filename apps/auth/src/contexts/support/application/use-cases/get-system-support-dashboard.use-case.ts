import { Inject, Injectable } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { ensureSystemActor } from '../../../../system-authz';
import {
  SUPPORT_TICKET_REPOSITORY,
  ticketDisplayId,
  type StoredSupportTicket,
  type SupportTicketRepository,
} from '../../domain/support-ticket.repository';
import {
  SUPPORT_MESSAGE_REPOSITORY,
  type SupportMessageRepository,
} from '../../domain/support-message.repository';
import {
  buildDashboardMetrics,
  DEFAULT_SLA_HOURS,
  needsAttention,
  recentlyFinished,
  unresolvedByTenant,
} from '../../domain/support-dashboard-metrics';
import { SYSTEM_SETTINGS_REPOSITORY, type SystemSettingsRepository } from '../../../../system-settings.repository';

@Injectable()
export class GetSystemSupportDashboardUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly ticketRepo: SupportTicketRepository,
    @Inject(SUPPORT_MESSAGE_REPOSITORY) private readonly messageRepo: SupportMessageRepository,
    @Inject(SYSTEM_SETTINGS_REPOSITORY) private readonly settings: SystemSettingsRepository,
  ) {}

  async execute(accessToken: string) {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository, {
      forbiddenMessage: 'You are not permitted to view the support dashboard',
    });

    const [byStatus, byCategory, resolvedToday, allTickets, settings] = await Promise.all([
      this.ticketRepo.countByStatus(),
      this.ticketRepo.countByCategory(),
      this.ticketRepo.countResolvedToday(),
      this.ticketRepo.findAll(),
      this.settings.get(),
    ]);

    const messagesByTicketId = new Map(
      await Promise.all(
        allTickets.map(
          async (ticket) =>
            [ticket.id, await this.messageRepo.findByTicketId(ticket.id)] as const,
        ),
      ),
    );
    const metrics = buildDashboardMetrics({
      tickets: allTickets,
      messagesByTicketId,
      slaHours: settings?.support?.responseTimeHours ?? DEFAULT_SLA_HOURS,
    });

    return {
      status: true,
      message: 'Support dashboard retrieved',
      data: {
        ...metrics,
        open: byStatus['open'] ?? 0,
        inProgress: byStatus['in_progress'] ?? 0,
        escalated: byStatus['escalated'] ?? 0,
        waitingOnTenant: byStatus['waiting_on_tenant'] ?? 0,
        resolved: byStatus['resolved'] ?? 0,
        closed: byStatus['closed'] ?? 0,
        resolvedToday,
        byCategory,
        topTenants: unresolvedByTenant(allTickets),
        needsAttention: needsAttention(allTickets).map(dashboardTicket),
        recentlyResolved: recentlyFinished(allTickets).map(dashboardTicket),
      },
    };
  }
}

/**
 * The same field set the ticket list returns, so a client can type both as one
 * shape. The cards need the timestamps: Needs Attention sorts by age and
 * Recently Resolved shows a relative-time chip, and neither can do that from a
 * row that carries none.
 */
export function dashboardTicket(ticket: StoredSupportTicket) {
  return {
    id: ticket.id,
    ticketNumber: ticket.ticketNumber,
    displayId: ticketDisplayId(ticket.ticketNumber),
    subject: ticket.subject,
    tenantId: ticket.tenantId,
    category: ticket.category,
    status: ticket.status,
    priority: ticket.priority,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    escalatedAt: ticket.escalatedAt?.toISOString() ?? null,
    resolvedAt: ticket.resolvedAt?.toISOString() ?? null,
    closedAt: ticket.closedAt?.toISOString() ?? null,
  };
}
