import { Inject, Injectable } from '@nestjs/common';
import { TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import { resolveActorUser } from '@auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { FleetFactsService } from '../../../../fleet-facts.service';
import { csvDateTime, csvTable, exportTimeZone, humanize } from '../../../../readable-csv';
import {
  SUPPORT_TICKET_REPOSITORY,
  ticketDisplayId,
  type SupportTicketRepository,
} from '../../domain/support-ticket.repository';
import { withReporterNames } from './list-my-support-tickets.use-case';
import { CATEGORY_LABELS, CHANNEL_LABELS } from './my-support.use-cases';

/**
 * What the wizard shows under "Context auto-attached", before the ticket
 * exists.
 *
 * Reads the same source the ticket will snapshot, so the preview and the
 * stored snapshot cannot disagree — a preview built from different data than
 * the record is worse than none, because the reporter believes they checked.
 */
@Injectable()
export class PreviewTicketContextUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(FleetFactsService) private readonly fleet: FleetFactsService,
  ) {}

  async execute(accessToken: string, contextType: string, contextId: string) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);

    if (contextType !== 'device' && contextType !== 'vehicle') {
      return {
        status: true,
        message: 'success',
        data: { available: false, contextType, contextId, snapshot: null },
      };
    }

    const snapshot = await this.fleet.contextSnapshot(actor.tenantId, contextType, contextId);
    return {
      status: true,
      message: 'success',
      data: {
        // False means the record could not be read, not that it is healthy.
        // The wizard should let the ticket be raised regardless.
        available: snapshot !== null,
        contextType,
        contextId,
        snapshot,
      },
    };
  }
}

const CSV_HEADERS = [
  'Ticket',
  'Title',
  'Category',
  'Channel',
  'Status',
  'Priority',
  'Reported by',
  'Created',
  'Resolved',
  'Closed',
];

@Injectable()
export class ExportMySupportTicketsUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository,
  ) {}

  /** Labels, reporter names and local dates, in the zone given (Africa/Lagos by default). */
  async execute(
    accessToken: string,
    filters: { status?: string; search?: string; category?: string; priority?: string; channel?: string },
    timezone?: string,
  ) {
    const actor = await resolveActorUser(accessToken, this.tokenService, this.users);
    // Tenant-scoped read, not the platform-wide one: an export is exactly the
    // place a scoping mistake becomes somebody else's data on disk.
    const tickets = await withReporterNames(this.users, await this.tickets.findAllForTenant(actor.tenantId, filters));
    const zone = exportTimeZone(timezone);

    return csvTable(
      CSV_HEADERS,
      tickets.map((ticket) => [
        ticketDisplayId(ticket.ticketNumber),
        ticket.subject,
        CATEGORY_LABELS[ticket.category] ?? humanize(ticket.category),
        ticket.channel ? (CHANNEL_LABELS[ticket.channel] ?? humanize(ticket.channel)) : '',
        TICKET_STATUS_LABELS[ticket.status] ?? humanize(ticket.status),
        humanize(ticket.priority),
        ticket.reporterName ?? '',
        csvDateTime(ticket.createdAt, zone),
        csvDateTime(ticket.resolvedAt, zone),
        csvDateTime(ticket.closedAt, zone),
      ]),
    );
  }
}

/** As the tickets screen labels them. */
const TICKET_STATUS_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In Progress',
  waiting_on_tenant: 'Awaiting Response',
  escalated: 'Escalated',
  resolved: 'Resolved',
  closed: 'Closed',
};
