import {
  INSTALLER_FIELD_TIPS,
  INSTALLER_PRIORITY_LABELS,
  INSTALLER_SUPPORT_CATEGORIES,
  INSTALLER_TICKET_STATUS_LABELS,
  installerCategoryLabel,
} from '@auth/installation/domain/installer-support';
import type { StoredInstallationOrder } from '@auth/installation/domain/installation-order.repository';
import { ticketDisplayId, type StoredSupportTicket } from '@auth/support/domain/support-ticket.repository';
import type { StoredSupportTicketAttachment } from '@auth/support/domain/support-ticket-attachment.repository';
import type { threadView, ticketHistory } from './system-ticket-thread';

const statusLabel = (status: string) => INSTALLER_TICKET_STATUS_LABELS[status] ?? status;

const categoryLabelOf = (ticket: StoredSupportTicket) => installerCategoryLabel(ticket.category, ticket.category === 'other' ? ticket.issueCode : null);

export function toInstallerTicketItem(ticket: StoredSupportTicket, reporter: string) {
  return {
    id: ticket.id,
    displayId: ticketDisplayId(ticket.ticketNumber),
    title: ticket.subject,
    message: ticket.description,
    reporter,
    channel: ticket.channel,
    category: ticket.category,
    categoryLabel: categoryLabelOf(ticket),
    status: ticket.status,
    statusLabel: statusLabel(ticket.status),
    priority: ticket.priority,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
  };
}

export function toRelatedJob(order: StoredInstallationOrder | null) {
  return order ? { id: order.id, jobNumber: order.orderNumber } : null;
}

export function toInstallerTicketDetail(parts: {
  ticket: StoredSupportTicket;
  reporter: string;
  relatedJob: StoredInstallationOrder | null;
  attachments: StoredSupportTicketAttachment[];
  messages: ReturnType<typeof threadView>;
  history: ReturnType<typeof ticketHistory>;
}) {
  const { ticket } = parts;
  return {
    id: ticket.id,
    title: ticket.subject,
    displayId: ticketDisplayId(ticket.ticketNumber),
    category: ticket.category,
    categoryLabel: categoryLabelOf(ticket),
    priority: ticket.priority,
    channel: ticket.channel,
    reporter: parts.reporter,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    status: ticket.status,
    statusLabel: statusLabel(ticket.status),
    description: ticket.description,
    relatedJob: toRelatedJob(parts.relatedJob),
    attachments: parts.attachments.filter((a) => !a.messageId).map((a) => ({ id: a.id, fileName: a.filename, size: a.sizeBytes, mimeType: a.contentType })),
    messages: parts.messages,
    history: parts.history,
  };
}

export function toJobIssueView(ticket: StoredSupportTicket) {
  return {
    ticketId: ticket.id,
    displayId: ticketDisplayId(ticket.ticketNumber),
    status: ticket.status,
    createdAt: ticket.createdAt.toISOString(),
  };
}

export function installerSupportOptions() {
  const categories = Object.entries(INSTALLER_SUPPORT_CATEGORIES).map(([key, category]) => ({
    key,
    label: category.label,
    description: category.description,
    chips: category.chips,
  }));
  return {
    supportCategories: categories,
    fieldTips: INSTALLER_FIELD_TIPS,
    priorities: Object.entries(INSTALLER_PRIORITY_LABELS).map(([key, label]) => ({ key, label })),
    ticketStatuses: Object.entries(INSTALLER_TICKET_STATUS_LABELS).map(([key, label]) => ({ key, label })),
    jobIssueTypes: categories.map(({ key, label }) => ({ key, label })),
  };
}
