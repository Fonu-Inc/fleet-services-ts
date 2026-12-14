/** One record for the whole lifecycle: the tenant and platform-admin sides share the same rows. */
export const SUPPORT_TICKET_STATUSES = [
  'open',
  'in_progress',
  'waiting_on_tenant',
  'escalated',
  'resolved',
  'closed',
] as const;
export type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];

/** Only platform staff may set these. */
export const SYSTEM_ONLY_TICKET_STATUSES: readonly SupportTicketStatus[] = [
  'escalated',
];

/** Escalated is left out: only the escalate route records who the ticket went to. */
export const STATUS_ROUTE_TICKET_STATUSES = SUPPORT_TICKET_STATUSES.filter(
  (status) => status !== 'escalated',
);

export const SUPPORT_TICKET_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export type SupportTicketPriority = (typeof SUPPORT_TICKET_PRIORITIES)[number];

/** Every value either the tenant form or the platform-admin side names, so one column serves both. */
export const SUPPORT_TICKET_CATEGORIES = [
  'device_tracking',
  'sim_connectivity',
  'messaging',
  'billing',
  'billing_subscription',
  'account_access',
  'compliance',
  'onboarding',
  'jobs_dispatch',
  'other',
] as const;
export type SupportTicketCategory = (typeof SUPPORT_TICKET_CATEGORIES)[number];

export const SUPPORT_TICKET_CONTEXT_TYPES = [
  'device',
  'sim',
  'vehicle',
  'whatsapp',
  'billing',
  'none',
] as const;
export type SupportTicketContextType = (typeof SUPPORT_TICKET_CONTEXT_TYPES)[number];

/** The form's Channel dropdown: the area of the issue, unlike contextType, which names a specific record. */
export const SUPPORT_TICKET_CHANNELS = [
  'device',
  'sim',
  'vehicle',
  'messaging',
  'billing',
  'other',
] as const;
export type SupportTicketChannel = (typeof SUPPORT_TICKET_CHANNELS)[number];

/** staff: raised by platform or back-office staff about a customer (relatedTenantId), filed under the system tenant. */
export const SUPPORT_TICKET_REPORTER_TYPES = ['tenant_user', 'installer', 'device_partner', 'staff'] as const;
export type SupportTicketReporterType = (typeof SUPPORT_TICKET_REPORTER_TYPES)[number];

export type StoredSupportTicket = {
  id: string;
  ticketNumber: number;
  /** 'system' for an installer's ticket; the job's customer is relatedTenantId. */
  tenantId: string;
  reporterType: SupportTicketReporterType;
  /** The installer id for an installer's ticket. */
  reporterId: string | null;
  relatedTenantId: string | null;
  relatedOrderId: string | null;
  issueCode: string | null;
  callbackPhone: string | null;
  category: string;
  subject: string;
  description: string;
  status: string;
  priority: string;
  channel: string | null;
  otherChannel: string | null;
  contextType: string;
  contextId: string | null;
  contextSnapshot: Record<string, unknown> | null;
  escalatedTo: string | null;
  escalatedReferenceId: string | null;
  escalationNotes: string | null;
  escalatedAt: Date | null;
  escalatedBy: string | null;
  assignedTo: string | null;
  createdBy: string;
  resolvedAt: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type SupportTicketFilters = {
  /** One status or a comma-separated list. */
  status?: string;
  category?: string;
  priority?: string;
  search?: string;
  reporterType?: SupportTicketReporterType;
  createdBy?: string;
  /** Matches the channel, or otherChannel case-insensitively (the chat widget uses otherChannel "live chat"). */
  channel?: string;
  /** Raised at or after / before. */
  createdFrom?: Date;
  createdBefore?: Date;
};

export function statusList(status?: string): string[] {
  return (status ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** The in-memory equivalent of the SQL field filters, shared by the in-memory repository. */
export function matchesFieldFilters(ticket: StoredSupportTicket, filters: SupportTicketFilters): boolean {
  const statuses = statusList(filters.status);
  const channel = filters.channel?.toLowerCase();
  return (
    (statuses.length === 0 || statuses.includes(ticket.status)) &&
    (!filters.category || statusList(filters.category).includes(ticket.category)) &&
    (!filters.createdFrom || ticket.createdAt >= filters.createdFrom) &&
    (!filters.createdBefore || ticket.createdAt < filters.createdBefore) &&
    (!filters.priority || statusList(filters.priority).includes(ticket.priority)) &&
    (!filters.reporterType || ticket.reporterType === filters.reporterType) &&
    (!filters.createdBy || ticket.createdBy === filters.createdBy) &&
    (!channel || ticket.channel === filters.channel || ticket.otherChannel?.toLowerCase() === channel)
  );
}

export type TicketReporter = { type: SupportTicketReporterType; id: string };
export type TicketPageRequest = { page: number; limit: number };

/** The fields a tenant-raised ticket carries for the reporter columns. */
export const TENANT_USER_REPORTER = {
  reporterType: 'tenant_user',
  reporterId: null,
  relatedTenantId: null,
  relatedOrderId: null,
  issueCode: null,
  callbackPhone: null,
} as const;

export function ticketDisplayId(ticketNumber: number): string {
  return `#tkt-${ticketNumber}`;
}

/** The ticket number a search names, from "#tkt-1000", "tkt-1000" or "1000". */
export function searchedTicketNumber(search: string): number | null {
  const digits = search.trim().replace(/^#?tkt-/i, '');
  return /^\d{1,15}$/.test(digits) ? Number(digits) : null;
}

/** Tenant list search: subject, description, internal id, or the ticket number in any form searchedTicketNumber reads. */
export function matchesTenantSearch(
  ticket: Pick<StoredSupportTicket, 'id' | 'subject' | 'description' | 'ticketNumber'>,
  search: string,
): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  if (searchedTicketNumber(q) === ticket.ticketNumber) return true;
  return [ticket.subject, ticket.description, ticket.id].some((field) => field.toLowerCase().includes(q));
}

export function withDisplayId<T extends { ticketNumber: number }>(ticket: T): T & { displayId: string } {
  return { ...ticket, displayId: ticketDisplayId(ticket.ticketNumber) };
}

export interface SupportTicketRepository {
  findAll(filters?: SupportTicketFilters): Promise<StoredSupportTicket[]>;
  /** Scoped to one tenant. The tenant screen must never see another tenant's ticket. */
  findAllForTenant(tenantId: string, filters?: SupportTicketFilters): Promise<StoredSupportTicket[]>;
  /** findAllForTenant with the search, ordering and paging done in the query. */
  findPageForTenant(
    tenantId: string,
    filters: SupportTicketFilters,
    page: TicketPageRequest,
  ): Promise<{ items: StoredSupportTicket[]; total: number }>;
  findById(id: string): Promise<StoredSupportTicket | null>;
  save(ticket: StoredSupportTicket): Promise<void>;
  countByStatus(): Promise<Record<string, number>>;
  countByStatusForTenant(tenantId: string): Promise<Record<string, number>>;
  countByCategory(): Promise<Record<string, number>>;
  countResolvedToday(): Promise<number>;
  countByTenant(): Promise<Array<{ tenantId: string; count: number }>>;
  nextTicketNumber(): Promise<number>;
  findForReporter(
    reporter: TicketReporter,
    filters: SupportTicketFilters,
    page: TicketPageRequest,
  ): Promise<{ items: StoredSupportTicket[]; total: number }>;
  countByStatusForReporter(reporter: TicketReporter): Promise<Record<string, number>>;
  /** Tickets about these installation orders, newest first; only `contextType` ones when given. */
  findByRelatedOrders(orderIds: string[], contextType?: string): Promise<StoredSupportTicket[]>;
}

/** Drops the escalation party once a ticket leaves escalated; escalatedAt and escalatedBy stay as history. */
export function clearEscalation(ticket: StoredSupportTicket): void {
  ticket.escalatedTo = null;
  ticket.escalatedReferenceId = null;
  ticket.escalationNotes = null;
}

export const SUPPORT_TICKET_REPOSITORY = Symbol('SUPPORT_TICKET_REPOSITORY');
