import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { EVENT_BUS, verifiedHandler, type BusHandler, type EventBus, type EventEnvelope } from '@shared/eventbus';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import {
  PLATFORM_USAGE_REPOSITORY,
  type PlatformUsageEvent,
  type PlatformUsageRepository,
} from './platform-usage-events';

/** Notification publishes one event per Dotgo send and one per delivery receipt. */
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
    const usage = smsUsageFromEvent(event);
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
    const provider = text(data.provider) ?? 'dotgo';
    if (text(data.kind) !== 'sms' || !reference || !outcome) return;
    const updated = await this.usage.recordOutcome('sms', provider, reference, outcome);
    if (!updated) this.logger.debug(`platform_usage_outcome_unmatched:${reference}:${outcome}`);
  }
}

export function smsUsageFromEvent(event: EventEnvelope): PlatformUsageEvent | null {
  const data = (event.data ?? {}) as Record<string, unknown>;
  const reference = text(data.provider_reference);
  const outcome = text(data.outcome);
  const units = Number(data.units);
  if (text(data.kind) !== 'sms' || !reference || !outcome || !Number.isInteger(units) || units < 0) return null;
  const occurredAt = new Date(event.occurred_at);
  const tenantId = text(data.tenant_id);
  return {
    occurredAt: Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt,
    kind: 'sms',
    purpose: (text(data.purpose) ?? 'generic').slice(0, 64),
    tenantId: tenantId && tenantId !== SYSTEM_TENANT_ID ? tenantId : null,
    subjectType: text(data.subject_type),
    subjectId: text(data.subject_id),
    provider: text(data.provider) ?? 'dotgo',
    providerReference: reference,
    units,
    recipientNetwork: text(data.recipient_network),
    outcome,
    isRetry: data.is_retry === true,
    sourceId: `sms:${reference}:${text(data.message_id) ?? ''}`,
  };
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}
