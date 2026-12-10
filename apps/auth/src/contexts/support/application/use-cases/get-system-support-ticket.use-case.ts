import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { ensureSystemActor } from '../../../../system-authz';
import { SUPPORT_TICKET_REPOSITORY, withDisplayId, type SupportTicketRepository } from '../../domain/support-ticket.repository';
import { InstallerTicketContextService } from '@auth/installation/application/services/installer-ticket-context.service';
import type { StoredUser } from '@auth/session/domain/ports/user-repository.port';

function displayName(user: StoredUser | null | undefined): string | null {
  return user?.profile?.fullName?.trim() || user?.email || null;
}
import { SUPPORT_MESSAGE_REPOSITORY, type SupportMessageRepository } from '../../domain/support-message.repository';
import {
  SUPPORT_TICKET_ATTACHMENT_REPOSITORY,
  type SupportTicketAttachmentRepository,
} from '../../domain/support-ticket-attachment.repository';
import { SUPPORT_TICKET_CSAT_REPOSITORY, type SupportTicketCsatRepository } from '../../domain/support-ticket-csat.repository';
import { toCsatView } from './my-support-ticket-csat.use-cases';

@Injectable()
export class GetSystemSupportTicketUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly ticketRepo: SupportTicketRepository,
    @Inject(SUPPORT_MESSAGE_REPOSITORY) private readonly messageRepo: SupportMessageRepository,
    @Inject(InstallerTicketContextService) private readonly installerTickets: InstallerTicketContextService,
    @Inject(SUPPORT_TICKET_ATTACHMENT_REPOSITORY)
    private readonly attachmentRepo: SupportTicketAttachmentRepository,
    @Optional() @Inject(SUPPORT_TICKET_CSAT_REPOSITORY) private readonly csatRepo?: SupportTicketCsatRepository,
  ) {}

  async execute(accessToken: string, ticketId: string) {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository, {
      forbiddenMessage: 'You are not permitted to view support tickets',
    });

    const ticket = await this.ticketRepo.findById(ticketId);
    if (!ticket) throw new NotFoundException(`Ticket ${ticketId} not found`);

    const [messages, facts, attachments, csat] = await Promise.all([
      this.messageRepo.findByTicketId(ticketId),
      this.installerTickets.describe([ticket]),
      this.attachmentRepo.findByTicketId(ticketId),
      this.csatRepo?.findByTicketId(ticketId) ?? null,
    ]);
    const installerReporter = facts.get(ticket.id)?.reporterName;
    const [creator, assignee] = await Promise.all([
      !installerReporter && ticket.createdBy ? this.userRepository.findById(ticket.createdBy) : null,
      ticket.assignedTo ? this.userRepository.findById(ticket.assignedTo) : null,
    ]);

    return {
      status: true,
      message: 'Support ticket retrieved',
      data: {
        ...withDisplayId(ticket),
        reporterName: installerReporter ?? displayName(creator),
        assigneeName: displayName(assignee),
        relatedJob: facts.get(ticket.id)?.relatedJob ?? null,
        escalatedAt: ticket.escalatedAt?.toISOString() ?? null,
        resolvedAt: ticket.resolvedAt?.toISOString() ?? null,
        closedAt: ticket.closedAt?.toISOString() ?? null,
        createdAt: ticket.createdAt.toISOString(),
        updatedAt: ticket.updatedAt.toISOString(),
        messages: messages.map((m) => ({
          ...m,
          createdAt: m.createdAt.toISOString(),
        })),
        attachments: attachments.map((a) => ({
          ...a,
          createdAt: a.createdAt.toISOString(),
        })),
        csat: toCsatView(csat),
      },
    };
  }
}
