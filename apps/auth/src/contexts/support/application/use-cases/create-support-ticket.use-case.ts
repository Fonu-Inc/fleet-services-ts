import { Inject, Injectable, Optional } from '@nestjs/common';
import { ForbiddenError } from '@auth/session';
import { resolveActorUser } from '@auth/session/application/use-cases/support/resolve-actor-user';
import type { TokenService } from '@auth/session/domain/ports/token-service.port';
import type { UserRepository } from '@auth/session/domain/ports/user-repository.port';
import { TOKEN_SERVICE, USER_REPOSITORY, ID_GENERATOR } from '@auth/session';
import type { IdGenerator } from '@auth/session/domain/ports/id-generator.port';
import { FleetFactsService } from '../../../../fleet-facts.service';
import { SupportTicketNotifierService } from '../services/support-ticket-notifier.service';
import {
  SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY,
  type SupportPartnerAssignmentRepository,
} from '../../../../support-partner-assignment.repository';
import {
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_CHANNELS,
  SUPPORT_TICKET_CONTEXT_TYPES,
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_REPOSITORY,
  TENANT_USER_REPORTER,
  withDisplayId,
  type StoredSupportTicket,
  type SupportTicketRepository,
} from '../../domain/support-ticket.repository';
export class InvalidTicketFieldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTicketFieldError';
  }
}

/** Snapshot keys fleet uses for the record id it resolved an IMEI or plate to. */
const CANONICAL_ID_KEYS: Record<string, string> = { device: 'deviceId', vehicle: 'vehicleId' };

/**
 * The record's own id when fleet resolved an IMEI or registration to it, so
 * the ticket links to the record however the reporter named it.
 */
export function canonicalContextId(
  contextType: string,
  requestedId: string | null,
  snapshot: Record<string, unknown> | null,
): string | null {
  const resolved = snapshot?.[CANONICAL_ID_KEYS[contextType] ?? ''];
  return typeof resolved === 'string' && resolved ? resolved : requestedId;
}

export type CreateSupportTicketCommand = {
  accessToken: string;
  subject: string;
  description: string;
  category: string;
  priority?: string;
  channel?: string;
  otherChannel?: string;
  contextType?: string;
  contextId?: string | null;
};

/**
 * Raises a ticket as the same kind of record the platform-admin screens
 * already list, assign and reply to — not a parallel one.
 */
@Injectable()
export class CreateSupportTicketUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(ID_GENERATOR) private readonly idGenerator: IdGenerator,
    @Inject(SUPPORT_TICKET_REPOSITORY) private readonly ticketRepo: SupportTicketRepository,
    @Inject(FleetFactsService) private readonly fleet: FleetFactsService,
    @Optional() @Inject(SupportTicketNotifierService) private readonly notifier?: SupportTicketNotifierService,
    @Optional() @Inject(SUPPORT_PARTNER_ASSIGNMENT_REPOSITORY) private readonly partners?: SupportPartnerAssignmentRepository,
  ) {}

  async execute(command: CreateSupportTicketCommand) {
    const actor = await resolveActorUser(command.accessToken, this.tokenService, this.userRepository);
    if (actor.tenantId === 'system') {
      throw new ForbiddenError('System actors cannot raise a tenant support ticket');
    }

    const subject = command.subject.trim();
    const description = command.description.trim();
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
    const otherChannel = command.otherChannel?.trim() || null;
    if (channel === 'other' && !otherChannel) {
      throw new InvalidTicketFieldError('otherChannel is required when channel is "other"');
    }
    if (otherChannel && otherChannel.length > 255) {
      throw new InvalidTicketFieldError('otherChannel must be 255 characters or fewer');
    }

    const contextType = command.contextType ?? 'none';
    if (!SUPPORT_TICKET_CONTEXT_TYPES.includes(contextType as never)) {
      throw new InvalidTicketFieldError(`contextType must be one of: ${SUPPORT_TICKET_CONTEXT_TYPES.join(', ')}`);
    }
    // A context id turns "GPS tracker offline" into something support can act
    // on without asking which tracker, so a type without an id is refused.
    if (contextType !== 'none' && !command.contextId?.trim()) {
      throw new InvalidTicketFieldError('contextId is required when contextType is not none');
    }

    const requestedContextId = contextType === 'none' ? null : (command.contextId?.trim() ?? null);
    // Read from the record itself, never taken from the request. A ticket
    // carrying device state the reporter supplied is a ticket that can claim a
    // device was offline when it never was, and support would act on it.
    const contextSnapshot = await this.snapshotFor(actor.tenantId!, contextType, requestedContextId);
    const contextId = canonicalContextId(contextType, requestedContextId, contextSnapshot);
    // A customer's ticket goes to their customer support partner when they have one.
    const supportPartner = (await this.partners?.findByTenant(actor.tenantId!))?.partnerUserId ?? null;

    const now = new Date();
    const ticket: StoredSupportTicket = {
      id: this.idGenerator.generate(),
      ticketNumber: await this.ticketRepo.nextTicketNumber(),
      tenantId: actor.tenantId!,
      ...TENANT_USER_REPORTER,
      category: command.category,
      subject,
      description,
      status: 'open',
      priority,
      channel,
      otherChannel: channel === 'other' ? otherChannel : null,
      contextType,
      contextId,
      contextSnapshot,
      escalatedTo: null,
      escalatedReferenceId: null,
      escalationNotes: null,
      escalatedAt: null,
      escalatedBy: null,
      assignedTo: supportPartner,
      createdBy: actor.id,
      resolvedAt: null,
      closedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.ticketRepo.save(ticket);
    await this.notifier?.notifyRaised(ticket.tenantId, ticket.id, { reporter_type: 'tenant_user' });

    return { ticket: withDisplayId(ticket) };
  }
  /**
   * The record's state at the moment the ticket was raised.
   *
   * Null when the record cannot be read. A fault is still worth logging when
   * the thing it is about is unreachable — refusing the ticket then would be
   * exactly backwards.
   */
  private async snapshotFor(
    tenantId: string,
    contextType: string,
    contextId: string | null,
  ): Promise<Record<string, unknown> | null> {
    if (!contextId) return null;
    if (contextType !== 'device' && contextType !== 'vehicle') return null;

    return this.fleet.contextSnapshot(tenantId, contextType, contextId);
  }

}