import { Inject, Injectable } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { SupportTicketAccess } from './staff-support-tickets.use-cases';
import { SUPPORT_TICKET_REPOSITORY, type SupportTicketRepository } from '../../domain/support-ticket.repository';
import { SUPPORT_MESSAGE_REPOSITORY, type SupportMessageRepository } from '../../domain/support-message.repository';

@Injectable()
export class ListSystemSupportTicketMessagesUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly ticketRepo: SupportTicketRepository,
    @Inject(SUPPORT_MESSAGE_REPOSITORY) private readonly messageRepo: SupportMessageRepository,
    @Inject(SupportTicketAccess) private readonly access: SupportTicketAccess,
  ) {}

  async execute(accessToken: string, ticketId: string) {
    await this.access.ticket(accessToken, await this.ticketRepo.findById(ticketId), ticketId, 'You are not permitted to view ticket messages');

    const messages = await this.messageRepo.findByTicketId(ticketId);

    return {
      status: true,
      message: 'Ticket messages retrieved',
      data: {
        ticketId,
        total: messages.length,
        messages: messages.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
      },
    };
  }
}
