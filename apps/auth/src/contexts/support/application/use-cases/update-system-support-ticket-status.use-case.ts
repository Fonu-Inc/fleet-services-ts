import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { ensureSystemActor, SYSTEM_MUTATOR_ROLES } from '../../../../system-authz';
import {
  clearEscalation,
  STATUS_ROUTE_TICKET_STATUSES,
  SUPPORT_TICKET_REPOSITORY,
  type SupportTicketRepository,
} from '../../domain/support-ticket.repository';
import { SupportTicketNotifierService } from '../services/support-ticket-notifier.service';
import { InstallerNotifier } from '@auth/installation/application/services/installer-notifier.service';

const VALID_STATUSES = new Set<string>(STATUS_ROUTE_TICKET_STATUSES);

export class InvalidTicketStatusError extends Error {
  constructor(status: string) {
    super(
      status === 'escalated'
        ? 'Tickets are escalated through PATCH /auth/system/support/tickets/:ticketId/escalate, which records the party'
        : `Invalid ticket status: ${status}`,
    );
  }
}

@Injectable()
export class UpdateSystemSupportTicketStatusUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly ticketRepo: SupportTicketRepository,
    @Inject(SupportTicketNotifierService) private readonly notifier: SupportTicketNotifierService,
    @Inject(InstallerNotifier) private readonly installerNotifier: InstallerNotifier,
  ) {}

  async execute(accessToken: string, ticketId: string, status: string) {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository, {
      allowedRoles: SYSTEM_MUTATOR_ROLES,
      forbiddenMessage: 'You are not permitted to update ticket status',
    });

    if (!VALID_STATUSES.has(status)) throw new InvalidTicketStatusError(status);

    const ticket = await this.ticketRepo.findById(ticketId);
    if (!ticket) throw new NotFoundException(`Ticket ${ticketId} not found`);

    const now = new Date();
    const changed = ticket.status !== status;
    ticket.status = status;
    ticket.updatedAt = now;
    clearEscalation(ticket);
    if (status === 'resolved') ticket.resolvedAt = now;
    if (status === 'closed') ticket.closedAt = now;

    await this.ticketRepo.save(ticket);
    await this.notifier.notifyStatusChanged(ticket.tenantId, ticketId, status);
    if (changed) await this.installerNotifier.notifyTicket(ticket, { status, at: now }, now);

    return {
      status: true,
      message: 'Ticket status updated',
      data: { ticketId, status },
    };
  }
}
