import { describe, expect, it } from 'vitest';
import {
  averageResolutionHours,
  averageResolutionMinutes,
  awaitingFirstResponse,
  buildDashboardMetrics,
  isSlaBreaching,
  needsAttention,
  recentlyFinished,
  resolvedWithinDays,
  unresolvedByTenant,
} from '../../../apps/auth/src/contexts/support/domain/support-dashboard-metrics';
import { TENANT_USER_REPORTER, type StoredSupportTicket } from '../../../apps/auth/src/contexts/support/domain/support-ticket.repository';
import type { StoredSupportMessage } from '../../../apps/auth/src/contexts/support/domain/support-message.repository';

const NOW = Date.parse('2026-09-07T12:00:00.000Z');

function hoursAgo(hours: number): Date {
  return new Date(NOW - hours * 3_600_000);
}

function ticket(overrides: Partial<StoredSupportTicket> = {}): StoredSupportTicket {
  return {
    id: 'tkt-1',
    ticketNumber: 1000,
    tenantId: 'tenant-1',
    ...TENANT_USER_REPORTER,
    category: 'device_tracking',
    subject: 'GPS tracker offline',
    description: 'Stopped reporting',
    status: 'open',
    priority: 'medium',
    channel: 'device',
    otherChannel: null,
    contextType: 'none',
    contextId: null,
    contextSnapshot: null,
    escalatedTo: null,
    escalatedReferenceId: null,
    escalationNotes: null,
    escalatedAt: null,
    escalatedBy: null,
    assignedTo: null,
    createdBy: 'user-1',
    resolvedAt: null,
    closedAt: null,
    createdAt: hoursAgo(1),
    updatedAt: hoursAgo(1),
    ...overrides,
  };
}

function message(overrides: Partial<StoredSupportMessage> = {}): StoredSupportMessage {
  return {
    id: 'msg-1',
    ticketId: 'tkt-1',
    senderId: 'agent-1',
    senderName: 'Support',
    senderRole: 'SYSTEM_ADMIN',
    message: 'Looking into it',
    isInternal: false,
    createdAt: hoursAgo(1),
    ...overrides,
  };
}

describe('SLA breach', () => {
  it('breaches once an unresolved ticket passes 24 hours', () => {
    expect(isSlaBreaching(ticket({ createdAt: hoursAgo(25) }), NOW)).toBe(true);
    expect(isSlaBreaching(ticket({ createdAt: hoursAgo(23) }), NOW)).toBe(false);
  });

  // A ticket that took three days but is finished is not still breaching.
  it('does not breach on a ticket that has been resolved or closed', () => {
    for (const status of ['resolved', 'closed']) {
      expect(isSlaBreaching(ticket({ status, createdAt: hoursAgo(72) }), NOW)).toBe(false);
    }
  });

  it('counts escalated and in-progress as still owed', () => {
    for (const status of ['escalated', 'in_progress']) {
      expect(isSlaBreaching(ticket({ status, createdAt: hoursAgo(30) }), NOW)).toBe(true);
    }
  });

  it('stops the clock while waiting on the tenant', () => {
    expect(isSlaBreaching(ticket({ status: 'waiting_on_tenant', createdAt: hoursAgo(30) }), NOW)).toBe(false);
  });

  it('uses the configured response commitment', () => {
    expect(isSlaBreaching(ticket({ createdAt: hoursAgo(5) }), NOW, 4)).toBe(true);
    expect(isSlaBreaching(ticket({ createdAt: hoursAgo(30) }), NOW, 48)).toBe(false);
  });
});

describe('Needs attention', () => {
  it('puts critical before high and the oldest first, leaving finished tickets out', () => {
    const picked = needsAttention([
      ticket({ id: 'new-high', priority: 'high', createdAt: hoursAgo(1) }),
      ticket({ id: 'old-high', priority: 'high', createdAt: hoursAgo(9) }),
      ticket({ id: 'critical-in-progress', status: 'in_progress', priority: 'critical', createdAt: hoursAgo(2) }),
      ticket({ id: 'resolved-critical', status: 'resolved', priority: 'critical', createdAt: hoursAgo(50) }),
      ticket({ id: 'low', priority: 'low', createdAt: hoursAgo(90) }),
    ]);
    expect(picked.map((t) => t.id)).toEqual(['critical-in-progress', 'old-high', 'new-high', 'low']);
  });
});

describe('Tickets by tenant', () => {
  it('counts unresolved tickets per customer, installer tickets under the job customer', () => {
    const counts = unresolvedByTenant([
      ticket({ id: 'a', tenantId: 't1' }),
      ticket({ id: 'b', tenantId: 't1', status: 'closed' }),
      ticket({ id: 'c', tenantId: 'system', reporterType: 'installer', relatedTenantId: 't2' }),
      ticket({ id: 'd', tenantId: 't2', status: 'escalated' }),
    ]);
    expect(counts).toEqual([{ tenantId: 't2', count: 2 }, { tenantId: 't1', count: 1 }]);
  });
});

describe('Recently resolved', () => {
  it('includes closed tickets, latest finish first', () => {
    const picked = recentlyFinished([
      ticket({ id: 'resolved', status: 'resolved', resolvedAt: hoursAgo(5) }),
      ticket({ id: 'closed', status: 'closed', closedAt: hoursAgo(1) }),
      ticket({ id: 'open' }),
    ]);
    expect(picked.map((t) => t.id)).toEqual(['closed', 'resolved']);
  });
});

describe('First-response backlog', () => {
  it('counts an open ticket with no reply after two hours', () => {
    expect(awaitingFirstResponse(ticket({ createdAt: hoursAgo(3) }), [], NOW)).toBe(true);
  });

  it('gives a new ticket its two hours first', () => {
    expect(awaitingFirstResponse(ticket({ createdAt: hoursAgo(1) }), [], NOW)).toBe(false);
  });

  it('clears once somebody has replied', () => {
    expect(awaitingFirstResponse(ticket({ createdAt: hoursAgo(3) }), [message()], NOW)).toBe(false);
  });

  // The reporter adding detail to their own ticket is not a first response.
  // Counting it would empty the card while nobody had actually replied.
  it('does not count the reporter replying to themselves', () => {
    const own = message({ senderId: 'user-1', senderRole: 'OWNER_OPERATOR' });
    expect(awaitingFirstResponse(ticket({ createdAt: hoursAgo(3) }), [own], NOW)).toBe(true);
  });

  it('only applies to open tickets', () => {
    expect(
      awaitingFirstResponse(ticket({ status: 'in_progress', createdAt: hoursAgo(5) }), [], NOW),
    ).toBe(false);
  });
});

describe('Average resolution time', () => {
  it('averages over tickets that actually resolved', () => {
    const hours = averageResolutionHours([
      ticket({ createdAt: hoursAgo(50), resolvedAt: hoursAgo(26) }),
      ticket({ createdAt: hoursAgo(20), resolvedAt: hoursAgo(8) }),
      ticket({ createdAt: hoursAgo(5) }),
    ]);
    expect(hours).toBe(18);
  });

  // An average over nothing is not a number worth showing, and zero would
  // read as instant resolution.
  it('is null when nothing has resolved', () => {
    expect(averageResolutionHours([ticket()])).toBeNull();
    expect(averageResolutionHours([])).toBeNull();
  });

  it('does not collapse a sub-three-minute average to zero', () => {
    const quick = [ticket({ createdAt: new Date(NOW - 102_000), resolvedAt: new Date(NOW) })];
    expect(averageResolutionHours(quick)).toBe(0.03);
    expect(averageResolutionMinutes(quick)).toBe(2);
  });

  it('reports minutes as null when nothing has resolved', () => {
    expect(averageResolutionMinutes([ticket()])).toBeNull();
  });
});

describe('Resolved in the last seven days', () => {
  it('counts only what resolved inside the window', () => {
    const tickets = [
      ticket({ resolvedAt: hoursAgo(20) }),
      ticket({ resolvedAt: hoursAgo(100) }),
      ticket({ resolvedAt: hoursAgo(200) }),
      ticket(),
    ];
    expect(resolvedWithinDays(tickets, 7, NOW)).toBe(2);
  });
});

describe('The dashboard cards together', () => {
  it('reports every counter from one pass over the tickets', () => {
    const tickets = [
      ticket({ id: 'a', status: 'open', priority: 'high', createdAt: hoursAgo(30) }),
      ticket({ id: 'b', status: 'in_progress', priority: 'critical', createdAt: hoursAgo(4) }),
      ticket({ id: 'c', status: 'escalated', priority: 'low', createdAt: hoursAgo(2) }),
      ticket({ id: 'd', status: 'waiting_on_tenant', priority: 'medium', createdAt: hoursAgo(3) }),
      ticket({ id: 'e', status: 'resolved', createdAt: hoursAgo(30), resolvedAt: hoursAgo(20) }),
    ];

    const metrics = buildDashboardMetrics({
      tickets,
      messagesByTicketId: new Map([['a', [message({ ticketId: 'a' })]]]),
      now: NOW,
    });

    expect(metrics).toEqual({
      // open + in_progress + escalated
      activeWorkload: 3,
      // unresolved, critical or high
      criticalHigh: 2,
      // unresolved and older than 24h
      slaBreaching: 1,
      // 'a' is old enough but has been replied to; nothing else qualifies
      firstResponseBacklog: 0,
      awaitingTenant: 1,
      avgResolutionHours: 10,
      avgResolutionMinutes: 600,
      resolvedLast7Days: 1,
      slaHours: 24,
    });
  });
});
