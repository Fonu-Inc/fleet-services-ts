import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { orFallback } from '@shared/errors';
import { EVENT_BUS, type EventBus } from '@shared/eventbus';
import { USER_REPOSITORY } from '@auth/session';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { SUPPORT_TICKET_REPOSITORY, ticketDisplayId, type SupportTicketRepository } from '../../domain/support-ticket.repository';
import { TenantNotificationPublisher } from '../../../../tenant-notification.publisher';

/** Socket event names the realtime gateway forwards to the tenant room as-is. */
export const SUPPORT_TICKET_EVENTS = {
  raised: 'support_ticket.raised',
  replied: 'support_ticket.replied',
  customerReplied: 'support_ticket.customer_replied',
  statusChanged: 'support_ticket.status_changed',
} as const;

const STATUS_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_on_tenant: 'Waiting on you',
  escalated: 'Escalated',
  resolved: 'Resolved',
  closed: 'Closed',
};

/** Tells a tenant when their ticket changes. Best-effort: the change is already saved. */
@Injectable()
export class SupportTicketNotifierService {
  private readonly logger = new Logger(SupportTicketNotifierService.name);

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Optional() @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets?: SupportTicketRepository,
    @Optional() @Inject(USER_REPOSITORY) private readonly users?: UserRepository,
    @Optional() @Inject(TenantNotificationPublisher) private readonly email?: TenantNotificationPublisher,
  ) {}

  async notifyRaised(tenantId: string, ticketId: string, data: Record<string, unknown> = {}): Promise<void> {
    await this.publish(tenantId, SUPPORT_TICKET_EVENTS.raised, { ...data, ...ids(ticketId) });
  }

  /** Support answered: the tenant room refreshes and the reporter is emailed. */
  async notifyReplied(tenantId: string, ticketId: string): Promise<void> {
    await this.publish(tenantId, SUPPORT_TICKET_EVENTS.replied, { ...ids(ticketId), ...(await this.reporterOf(ticketId)) });
    await this.emailReporter(ticketId, (ref) => `Support replied to your ticket ${ref}.`);
  }

  /** Support moved the ticket: the tenant room refreshes and the reporter is emailed. */
  async notifyStatusChanged(tenantId: string, ticketId: string, status: string): Promise<void> {
    await this.publish(tenantId, SUPPORT_TICKET_EVENTS.statusChanged, { ...ids(ticketId), status, ...(await this.reporterOf(ticketId)) });
    await this.emailReporter(
      ticketId,
      (ref) => `Your ticket ${ref} is now ${STATUS_LABELS[status] ?? status}.`,
    );
  }

  /** The tenant's own reply: other screens of the account refresh and the platform side can react. */
  async notifyCustomerReplied(tenantId: string, ticketId: string, status: string): Promise<void> {
    await this.publish(tenantId, SUPPORT_TICKET_EVENTS.customerReplied, { ...ids(ticketId), status });
  }

  /** The tenant closed or reopened it themselves, so nobody is emailed about their own action. */
  async notifyCustomerStatusChanged(tenantId: string, ticketId: string, status: string): Promise<void> {
    await this.publish(tenantId, SUPPORT_TICKET_EVENTS.statusChanged, { ...ids(ticketId), status });
  }

  /** Lets the notification service push the tenant user who raised the ticket. */
  private async reporterOf(ticketId: string): Promise<Record<string, string>> {
    const tickets = this.tickets;
    if (!tickets) return {};
    return orFallback(
      async (): Promise<Record<string, string>> => {
        const ticket = await tickets.findById(ticketId);
        if (!ticket || ticket.reporterType !== 'tenant_user') return {};
        return { reporter_user_id: ticket.createdBy, ticket_ref: ticketDisplayId(ticket.ticketNumber) };
      },
      {},
      (error) =>
        this.logger.warn(
          `support_ticket_reporter_lookup_failed:${ticketId}:${error instanceof Error ? error.message : 'unknown'}`,
        ),
    );
  }

  private async emailReporter(ticketId: string, line: (ref: string) => string): Promise<void> {
    const { tickets, users, email } = this;
    if (!tickets || !users || !email) return;
    await orFallback(
      async () => {
        const ticket = await tickets.findById(ticketId);
        if (!ticket || ticket.reporterType !== 'tenant_user') return;
        const reporter = await users.findById(ticket.createdBy);
        if (!reporter?.email) return;
        const ref = ticketDisplayId(ticket.ticketNumber);
        await email.notify({
          tenantId: ticket.tenantId,
          recipient: reporter.email,
          channel: 'email',
          notificationType: 'support_ticket_update',
          content: `${line(ref)}\n\n${ticket.subject}\n\nOpen Ticketing & Support in FleetPro to see the details.`,
        });
      },
      undefined,
      (error) =>
        this.logger.warn(
          `support_ticket_email_failed:${ticketId}:${error instanceof Error ? error.message : 'unknown'}`,
        ),
    );
  }

  private async publish(tenantId: string, type: string, data: Record<string, unknown>): Promise<void> {
    await orFallback(
      () =>
        this.bus.publish(`tm.${tenantId}.${type}`, {
          id: crypto.randomUUID(),
          type,
          version: 1,
          occurred_at: new Date().toISOString(),
          tenant_id: tenantId,
          data,
        }),
      undefined,
      (error) =>
        this.logger.warn(
          `support_ticket_notify_failed:${tenantId}:${data.ticket_id}:${error instanceof Error ? error.message : 'unknown'}`,
        ),
    );
  }
}

/** snake_case for bus consumers, camelCase for the browser. */
function ids(ticketId: string) {
  return { ticket_id: ticketId, ticketId };
}
