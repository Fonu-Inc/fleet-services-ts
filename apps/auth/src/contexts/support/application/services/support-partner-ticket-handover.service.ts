import { Inject, Injectable } from '@nestjs/common';
import {
  SUPPORT_TICKET_REPOSITORY,
  type SupportTicketRepository,
} from '../../domain/support-ticket.repository';

const FINISHED = new Set(['resolved', 'closed']);

/** Open tickets held by someone who is no longer a support partner go back to the queue. */
@Injectable()
export class SupportPartnerTicketHandover {
  constructor(@Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository) {}

  /** Open tickets with `from` move to `to`, or back to the queue with null; limited to `tenantIds` when given. */
  async move(from: string, to: string | null, tenantIds?: readonly string[]): Promise<number> {
    if (from === to) return 0;
    const candidates = tenantIds
      ? (await Promise.all(tenantIds.map((tenantId) => this.tickets.findAllForTenant(tenantId)))).flat()
      : await this.tickets.findAll();
    const now = new Date();
    let moved = 0;
    for (const ticket of candidates) {
      if (ticket.assignedTo !== from || FINISHED.has(ticket.status)) continue;
      await this.tickets.save({ ...ticket, assignedTo: to, updatedAt: now });
      moved += 1;
    }
    return moved;
  }
}
