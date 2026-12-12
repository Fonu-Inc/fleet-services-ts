import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { AppConfigService } from '@shared/config';
import { EVENT_BUS, verifiedHandler, type EventBus } from '@shared/eventbus';

const SUBJECT_TYPE = 'payment.event';

/** The webhook can land on any pod, so events go through the bus and each pod serves its own open streams. */
@Injectable()
export class PaymentEventService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PaymentEventService.name);
  private readonly subjects = new Map<string, Subject<{ data: unknown }>>();
  private unsub?: () => Promise<void>;

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async onApplicationBootstrap() {
    this.unsub = await this.bus.subscribeEveryInstance?.(
      `tm.*.${SUBJECT_TYPE}`,
      verifiedHandler(async (envelope) => this.deliver(envelope.tenant_id, envelope.data.event), {
        secret: this.config.eventSigningSecret,
        acceptUnsigned: this.config.eventAcceptUnsigned,
        logger: this.logger,
      }),
    );
  }

  async onApplicationShutdown() {
    await this.unsub?.();
  }

  subscribe(tenantId: string): Observable<{ data: unknown }> {
    if (!this.subjects.has(tenantId)) {
      this.subjects.set(tenantId, new Subject());
    }
    return this.subjects.get(tenantId)!.asObservable();
  }

  emit(tenantId: string, event: unknown): void {
    if (!this.bus.subscribeEveryInstance || !this.bus.publishEveryInstance) return this.deliver(tenantId, event);
    const envelope = {
      id: randomUUID(),
      type: SUBJECT_TYPE,
      version: 1,
      occurred_at: new Date().toISOString(),
      tenant_id: tenantId,
      data: { event },
    };
    // Without the bus, this pod's own streams still get the event.
    this.bus.publishEveryInstance(`tm.${tenantId}.${SUBJECT_TYPE}`, envelope).catch((error: Error) => {
      this.logger.warn(`payment_event_publish_failed:tenant=${tenantId}:${error.message}`);
      this.deliver(tenantId, event);
    });
  }

  private deliver(tenantId: string, event: unknown): void {
    const subject = this.subjects.get(tenantId);
    if (subject) {
      subject.next({ data: event });
      subject.complete();
      this.subjects.delete(tenantId);
    }
  }
}
