import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { EVENT_BUS, verifiedHandler, type BusHandler, type EventBus, type EventEnvelope } from '@shared/eventbus';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import {
  PLATFORM_USAGE_REPOSITORY,
  type PlatformUsageEvent,
  type PlatformUsageKind,
  type PlatformUsageRepository,
} from './platform-usage-events';

/** What notification sends through a provider, and the unit each is billed in. */
const MESSAGE_KINDS: Record<string, { provider: string; unitName: string }> = {
  sms: { provider: 'dotgo', unitName: 'sms_segment' },
  whatsapp: { provider: 'meta', unitName: 'message' },
  email: { provider: 'smtp', unitName: 'email' },
};

/** Notification publishes one event per message a provider answered and one per delivery receipt. */
@Injectable()
export class PlatformUsageListener implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PlatformUsageListener.name);
  private readonly unsubs: Array<() => Promise<void>> = [];

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(PLATFORM_USAGE_REPOSITORY) private readonly usage: PlatformUsageRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap() {
    this.unsubs.push(
      ...(await Promise.all([
        this.bus.subscribe('tm.*.message.usage.recorded', this.verified((event) => this.handleRecorded(event))),
        this.bus.subscribe('tm.*.message.usage.outcome', this.verified((event) => this.handleOutcome(event))),
      ])),
    );
  }

  async onApplicationShutdown() {
    await Promise.allSettled(this.unsubs.map((unsub) => unsub()));
  }

  private verified(handler: BusHandler): BusHandler {
    return verifiedHandler(handler, {
      secret: this.config.eventSigningSecret,
      acceptUnsigned: this.config.eventAcceptUnsigned,
      logger: this.logger,
    });
  }

  async handleRecorded(event: EventEnvelope): Promise<void> {
    const usage = messageUsageFromEvent(event);
    if (!usage) {
      this.logger.warn(`platform_usage_event_invalid:${event.id}`);
      return;
    }
    await this.usage.append(usage);
  }

  async handleOutcome(event: EventEnvelope): Promise<void> {
    const data = (event.data ?? {}) as Record<string, unknown>;
    const reference = text(data.provider_reference);
    const outcome = text(data.outcome);
    const kind = text(data.kind) ?? '';
    const defaults = MESSAGE_KINDS[kind];
    if (!defaults || !reference || !outcome) return;
    const updated = await this.usage.recordOutcome(kind as PlatformUsageKind, text(data.provider) ?? defaults.provider, reference, outcome);
    if (!updated) this.logger.debug(`platform_usage_outcome_unmatched:${reference}:${outcome}`);
  }
}

export function messageUsageFromEvent(event: EventEnvelope): PlatformUsageEvent | null {
  const data = (event.data ?? {}) as Record<string, unknown>;
  const reference = text(data.provider_reference);
  const outcome = text(data.outcome);
  const units = Number(data.units);
  const kind = text(data.kind) ?? '';
  const defaults = MESSAGE_KINDS[kind];
  if (!defaults || !outcome || !Number.isInteger(units) || units < 0) return null;
  if (kind === 'sms' && !reference) return null;
  const messageId = text(data.message_id);
  const actorId = text(data.actor_id);
  const messageType = text(data.message_type);
  const templateName = text(data.template_name);
  const occurredAt = new Date(event.occurred_at);
  const tenantId = text(data.tenant_id);
  return {
    occurredAt: Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt,
    kind: kind as PlatformUsageKind,
    purpose: (text(data.purpose) ?? 'generic').slice(0, 64),
    tenantId: tenantId && tenantId !== SYSTEM_TENANT_ID ? tenantId : null,
    subjectType: text(data.subject_type),
    subjectId: text(data.subject_id),
    provider: text(data.provider) ?? defaults.provider,
    providerReference: reference,
    units,
    unitName: defaults.unitName,
    recipientNetwork: text(data.recipient_network),
    outcome,
    isRetry: data.is_retry === true,
    // Email has no provider reference; the event id is stable across redeliveries.
    sourceId: kind === 'sms' ? `sms:${reference}:${messageId ?? ''}` : `${kind}:${reference ?? event.id}`,
    actorType: actorId ? 'user' : 'system',
    actorId,
    chargeReference: messageId,
    details: { ...(messageType && { messageType }), ...(templateName && { templateName }) },
  };
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}
