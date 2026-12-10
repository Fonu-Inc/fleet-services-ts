import type { StoredSupportTicket } from './support-ticket.repository';
import type { StoredSupportMessage } from './support-message.repository';

/** The response commitment used when settings carry none (Settings > Support Preferences). */
export const DEFAULT_SLA_HOURS = 24;

/** Open with nobody having replied for longer than this is a first-response backlog. */
export const FIRST_RESPONSE_AFTER_MS = 2 * 60 * 60 * 1000;

/** Statuses that mean work is still owed on the ticket. */
export const UNRESOLVED_STATUSES: readonly string[] = [
  'open',
  'in_progress',
  'waiting_on_tenant',
  'escalated',
];

/** Statuses counted as the team's current load. */
export const ACTIVE_WORKLOAD_STATUSES: readonly string[] = ['open', 'in_progress', 'escalated'];

export const TOP_PRIORITIES: readonly string[] = ['critical', 'high'];

const PRIORITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export type SupportDashboardMetrics = {
  activeWorkload: number;
  criticalHigh: number;
  slaBreaching: number;
  firstResponseBacklog: number;
  awaitingTenant: number;
  avgResolutionHours: number | null;
  avgResolutionMinutes: number | null;
  resolvedLast7Days: number;
  slaHours: number;
};

export function isUnresolved(ticket: Pick<StoredSupportTicket, 'status'>): boolean {
  return UNRESOLVED_STATUSES.includes(ticket.status);
}

/**
 * Tickets nobody has answered yet.
 *
 * "Answered" means a reply from someone other than the person who raised it.
 * A reporter adding detail to their own ticket is not a first response, and
 * counting it as one would empty this card while nobody had actually replied.
 */
export function awaitingFirstResponse(
  ticket: StoredSupportTicket,
  messages: StoredSupportMessage[],
  now: number,
): boolean {
  if (ticket.status !== 'open') return false;
  if (now - ticket.createdAt.getTime() < FIRST_RESPONSE_AFTER_MS) return false;

  return !messages.some((message) => message.senderId !== ticket.createdBy);
}

/** Waiting on the tenant stops the clock: the next move is theirs. */
export function isSlaBreaching(ticket: StoredSupportTicket, now: number, slaHours = DEFAULT_SLA_HOURS): boolean {
  if (!isUnresolved(ticket) || ticket.status === 'waiting_on_tenant') return false;
  return now - ticket.createdAt.getTime() > slaHours * 3_600_000;
}

/** Unresolved tickets, most urgent first: priority, then oldest. */
export function needsAttention(tickets: StoredSupportTicket[], limit = 5): StoredSupportTicket[] {
  return tickets
    .filter(isUnresolved)
    .sort(
      (a, b) =>
        (PRIORITY_RANK[a.priority] ?? 4) - (PRIORITY_RANK[b.priority] ?? 4) ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    )
    .slice(0, limit);
}

/** The customer a ticket is about: its own tenant, or the related tenant for installer and support-partner tickets. */
export function customerTenantOf(ticket: Pick<StoredSupportTicket, 'reporterType' | 'tenantId' | 'relatedTenantId'>): string | null {
  return ticket.reporterType === 'tenant_user' ? ticket.tenantId : ticket.relatedTenantId;
}

/** Current load: unresolved tickets per customer tenant, heaviest first. */
export function unresolvedByTenant(tickets: StoredSupportTicket[], limit = 8): Array<{ tenantId: string; count: number }> {
  const counts = new Map<string, number>();
  for (const ticket of tickets) {
    const tenantId = customerTenantOf(ticket);
    if (tenantId && isUnresolved(ticket)) counts.set(tenantId, (counts.get(tenantId) ?? 0) + 1);
  }
  return [...counts]
    .map(([tenantId, count]) => ({ tenantId, count }))
    .sort((a, b) => b.count - a.count || a.tenantId.localeCompare(b.tenantId))
    .slice(0, limit);
}

/** Latest finished tickets, resolved or closed, by when they finished. */
export function recentlyFinished(tickets: StoredSupportTicket[], limit = 5): StoredSupportTicket[] {
  const finishedAt = (t: StoredSupportTicket) => (t.resolvedAt ?? t.closedAt)?.getTime() ?? 0;
  return tickets
    .filter((t) => (t.status === 'resolved' || t.status === 'closed') && finishedAt(t) > 0)
    .sort((a, b) => finishedAt(b) - finishedAt(a))
    .slice(0, limit);
}

/**
 * Mean time from raised to resolved, over tickets that actually resolved.
 *
 * Null when none have. An average over nothing is not a number worth showing,
 * and zero would read as instant resolution.
 */
function averageResolutionMs(tickets: StoredSupportTicket[]): number | null {
  const resolved = tickets.filter((ticket) => ticket.resolvedAt !== null);
  if (resolved.length === 0) return null;

  const totalMs = resolved.reduce(
    (total, ticket) => total + (ticket.resolvedAt!.getTime() - ticket.createdAt.getTime()),
    0,
  );
  return totalMs / resolved.length;
}

/** Two decimals: one would round anything under three minutes to zero. */
export function averageResolutionHours(tickets: StoredSupportTicket[]): number | null {
  const ms = averageResolutionMs(tickets);
  return ms === null ? null : Math.round((ms / 3_600_000) * 100) / 100;
}

export function averageResolutionMinutes(tickets: StoredSupportTicket[]): number | null {
  const ms = averageResolutionMs(tickets);
  return ms === null ? null : Math.round(ms / 60_000);
}

export function resolvedWithinDays(
  tickets: StoredSupportTicket[],
  days: number,
  now: number,
): number {
  const since = now - days * 24 * 60 * 60 * 1000;
  return tickets.filter(
    (ticket) => ticket.resolvedAt !== null && ticket.resolvedAt.getTime() >= since,
  ).length;
}

export function buildDashboardMetrics(input: {
  tickets: StoredSupportTicket[];
  messagesByTicketId: Map<string, StoredSupportMessage[]>;
  now?: number;
  slaHours?: number;
}): SupportDashboardMetrics {
  const now = input.now ?? Date.now();
  const slaHours = input.slaHours ?? DEFAULT_SLA_HOURS;
  const { tickets } = input;

  return {
    activeWorkload: tickets.filter((ticket) => ACTIVE_WORKLOAD_STATUSES.includes(ticket.status))
      .length,
    criticalHigh: tickets.filter(
      (ticket) => isUnresolved(ticket) && TOP_PRIORITIES.includes(ticket.priority),
    ).length,
    slaBreaching: tickets.filter((ticket) => isSlaBreaching(ticket, now, slaHours)).length,
    firstResponseBacklog: tickets.filter((ticket) =>
      awaitingFirstResponse(ticket, input.messagesByTicketId.get(ticket.id) ?? [], now),
    ).length,
    awaitingTenant: tickets.filter((ticket) => ticket.status === 'waiting_on_tenant').length,
    avgResolutionHours: averageResolutionHours(tickets),
    avgResolutionMinutes: averageResolutionMinutes(tickets),
    resolvedLast7Days: resolvedWithinDays(tickets, 7, now),
    slaHours,
  };
}
