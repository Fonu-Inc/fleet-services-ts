import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ForbiddenError, ID_GENERATOR, TOKEN_SERVICE, USER_REPOSITORY } from '@auth/session';
import { resolveActorUser } from '@auth/session/application/use-cases/support/resolve-actor-user';
import type { IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { BackOfficeScope } from '../../../../back-office-scope';
import { ListSystemTenantsUseCase } from '../../../../list-system-tenants.use-case';
import { customerTenantOf } from '../../domain/support-dashboard-metrics';
import {
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_CHANNELS,
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_REPOSITORY,
  withDisplayId,
  type StoredSupportTicket,
  type SupportTicketRepository,
} from '../../domain/support-ticket.repository';
import { SupportTicketNotifierService } from '../services/support-ticket-notifier.service';
import { TicketAttachmentUploaderService, type TicketAttachmentUpload } from '../services/ticket-attachment-uploader.service';
import { InvalidTicketFieldError } from './create-support-ticket.use-case';

/**
 * Who may read which tickets in the admin portal: platform staff every ticket,
 * a customer support partner only tickets about their assigned customers.
 */
@Injectable()
export class SupportTicketAccess {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(BackOfficeScope) private readonly scopes: BackOfficeScope,
    @Optional() @Inject(ListSystemTenantsUseCase) private readonly tenants?: ListSystemTenantsUseCase,
  ) {}

  /** Who may raise tickets about which customers: readers of tickets, and order management for its enterprise customers. */
  async raiser(accessToken: string, forbiddenMessage: string) {
    const actor = await resolveActorUser(accessToken, this.tokens, this.users);
    const scope = await this.scopes.of(actor);
    if (scope?.kind === 'all') return { actor, covers: (_tenantId: string) => true };
    if (scope?.kind === 'assigned') return { actor, covers: (tenantId: string) => scope.tenantIds.has(tenantId) };
    if (scope?.kind === 'enterprise' && this.tenants) {
      const visible = new Set((await this.tenants.listVisible(accessToken)).map((tenant) => tenant.id));
      return { actor, covers: (tenantId: string) => visible.has(tenantId) };
    }
    throw new ForbiddenError(forbiddenMessage);
  }

  async resolve(accessToken: string, forbiddenMessage: string) {
    const actor = await resolveActorUser(accessToken, this.tokens, this.users);
    const scope = await this.scopes.of(actor);
    if (scope?.kind === 'all') return { actor, visible: (_ticket: StoredSupportTicket) => true };
    if (scope?.kind === 'assigned') {
      const tenantIds = scope.tenantIds;
      return {
        actor,
        visible: (ticket: StoredSupportTicket) => {
          const customer = customerTenantOf(ticket);
          return !!customer && tenantIds.has(customer);
        },
      };
    }
    throw new ForbiddenError(forbiddenMessage);
  }

  /** The ticket, or not-found when it is outside the caller's customers. */
  async ticket(accessToken: string, ticket: StoredSupportTicket | null, ticketId: string, forbiddenMessage: string) {
    const access = await this.resolve(accessToken, forbiddenMessage);
    if (!ticket || !access.visible(ticket)) throw new NotFoundException(`Ticket ${ticketId} not found`);
    return access.actor;
  }
}

export type RaiseStaffTicketCommand = {
  tenantId: string;
  subject: string;
  description: string;
  category: string;
  priority?: string;
  channel?: string;
  otherChannel?: string;
};

/** A ticket staff raise about one customer for platform support to act on. The customer does not see it. */
@Injectable()
export class RaiseStaffSupportTicketUseCase {
  constructor(
    @Inject(SupportTicketAccess) private readonly access: SupportTicketAccess,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository,
    @Optional() @Inject(SupportTicketNotifierService) private readonly notifier?: SupportTicketNotifierService,
  ) {}

  async execute(accessToken: string, command: RaiseStaffTicketCommand) {
    const subject = command.subject?.trim() ?? '';
    const description = command.description?.trim() ?? '';
    if (!subject) throw new InvalidTicketFieldError('A subject is required');
    if (!description) throw new InvalidTicketFieldError('A description is required');
    if (!SUPPORT_TICKET_CATEGORIES.includes(command.category as never)) {
      throw new InvalidTicketFieldError(`category must be one of: ${SUPPORT_TICKET_CATEGORIES.join(', ')}`);
    }
    const priority = command.priority ?? 'medium';
    if (!SUPPORT_TICKET_PRIORITIES.includes(priority as never)) {
      throw new InvalidTicketFieldError(`priority must be one of: ${SUPPORT_TICKET_PRIORITIES.join(', ')}`);
    }
    const channel = command.channel ?? null;
    if (channel && !SUPPORT_TICKET_CHANNELS.includes(channel as never)) {
      throw new InvalidTicketFieldError(`channel must be one of: ${SUPPORT_TICKET_CHANNELS.join(', ')}`);
    }
    const otherChannel = channel === 'other' ? command.otherChannel?.trim().slice(0, 255) || null : null;
    if (channel === 'other' && !otherChannel) throw new InvalidTicketFieldError('otherChannel is required when channel is "other"');

    const { actor, covers } = await this.access.raiser(accessToken, 'You are not permitted to raise support tickets');
    if (!covers(command.tenantId)) throw new NotFoundException(`Tenant ${command.tenantId} not found`);
    const now = new Date();
    const ticket: StoredSupportTicket = {
      id: this.ids.generate(),
      ticketNumber: await this.tickets.nextTicketNumber(),
      tenantId: SYSTEM_TENANT_ID,
      reporterType: 'staff',
      reporterId: actor.id,
      relatedTenantId: command.tenantId,
      relatedOrderId: null,
      issueCode: null,
      callbackPhone: null,
      category: command.category,
      subject,
      description,
      status: 'open',
      priority,
      channel,
      otherChannel,
      contextType: 'none',
      contextId: null,
      contextSnapshot: null,
      escalatedTo: null,
      escalatedReferenceId: null,
      escalationNotes: null,
      escalatedAt: null,
      escalatedBy: null,
      assignedTo: null,
      createdBy: actor.id,
      resolvedAt: null,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.tickets.save(ticket);
    await this.notifier?.notifyRaised(ticket.tenantId, ticket.id, { reporter_type: 'staff' });
    return { ticket: withDisplayId(ticket) };
  }
}

/** Files on a ticket the caller raised from the admin portal. */
@Injectable()
export class AddStaffTicketAttachmentUseCase {
  constructor(
    @Inject(SupportTicketAccess) private readonly access: SupportTicketAccess,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly tickets: SupportTicketRepository,
    @Inject(TicketAttachmentUploaderService) private readonly uploader: TicketAttachmentUploaderService,
  ) {}

  async execute(accessToken: string, ticketId: string, files: TicketAttachmentUpload[]) {
    const ticket = await this.tickets.findById(ticketId);
    const { actor } = await this.access.raiser(accessToken, 'You are not permitted to attach files');
    if (!ticket || ticket.reporterType !== 'staff' || ticket.createdBy !== actor.id) throw new NotFoundException(`Ticket ${ticketId} not found`);
    return this.uploader.upload({ tenantId: ticket.tenantId, ticketId, messageId: null, uploadedBy: actor.id, files });
  }
}
