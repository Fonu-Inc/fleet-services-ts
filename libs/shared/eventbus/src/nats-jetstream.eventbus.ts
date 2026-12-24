import {
  AckPolicy,
  connect,
  DeliverPolicy,
  JSONCodec,
  type ConnectionOptions,
  type JetStreamClient,
  type NatsConnection,
} from "nats";
import { attempt, errorMessage, orFallback } from "@shared/errors";
import { AppLogger } from "@shared/logger";
import { signBusEvent, type BusHandler } from "./bus-signature";
import type { EventBus } from "./event-bus.interface";
import type { EventEnvelope } from "./event-envelope";

/** The login a service presents to the bus. Empty connects anonymously. */
export type NatsCredentials = { user?: string; password?: string };

export function natsLogin(credentials: NatsCredentials): Pick<ConnectionOptions, "user" | "pass"> {
  return credentials.user ? { user: credentials.user, pass: credentials.password } : {};
}

/**
 * A tls:// address refuses a server that offers no encryption. A nats:// one says null, because the
 * client otherwise tries TLS whenever the server offers it, and fails without our authority.
 */
export function natsServer(url: string): Pick<ConnectionOptions, "servers" | "tls"> {
  return url.startsWith("tls://") ? { servers: url, tls: {} } : { servers: url, tls: null };
}

function sanitizeJetStreamName(streamName: string): string {
  const normalized = streamName
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

  return normalized || "truckmoov_events";
}

/** `optional`: outside production, subscribing without a bus is a no-op instead of a boot failure. */
export type NatsBusOptions = { signingSecret?: string; optional?: boolean };

const MAX_DELIVERIES = 10;
const REDELIVERY_DELAY_MS = 5_000;
const NO_UNSUBSCRIBE = async () => Promise.resolve();
/** Same list as mainStreamDomains in services-go pkg/eventbus/streams.go; keep them in step. */
const MAIN_STREAM_DOMAINS = [
  "access", "activity", "alert", "compliance", "device", "dlq", "driver",
  "fleet", "job", "mailbox", "message", "messaging", "report", "settings",
  "sim", "spending", "support_ticket", "tenant", "tracking", "vehicle",
  "wallet", "waybill",
];
/** Waits before each retry when no stream answered, e.g. while a stream is being moved. */
const NO_RESPONDERS_RETRY_MS = [250, 1_000, 3_000];

function isNoResponders(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "503";
}

export class NatsJetStreamEventBus implements EventBus {
  private connection: NatsConnection | null = null;
  private connecting: Promise<JetStreamClient | null> | null = null;
  private readonly jsonCodec = JSONCodec<EventEnvelope>();
  private readonly streamName: string;
  private warnedUnsigned = false;

  constructor(
    private readonly logger: AppLogger,
    private readonly natsUrl: string,
    streamName: string,
    private readonly credentials: NatsCredentials = {},
    private readonly options: NatsBusOptions = {},
  ) {
    // JetStream stream names cannot contain "." even though event subjects do.
    this.streamName = sanitizeJetStreamName(streamName);
    if (this.streamName !== streamName) {
      this.logger.warn("Sanitized invalid JetStream stream name", {
        configuredStream: streamName,
        effectiveStream: this.streamName,
      });
    }
  }

  async publish<TData extends Record<string, unknown>>(
    subject: string,
    envelope: EventEnvelope<TData>,
    options?: { requireAck: boolean },
  ): Promise<void> {
    const js = await this.getJetStream();
    if (!js) {
      if (options?.requireAck) throw new Error("NATS is not reachable");
      this.logger.warn("Skipping publish because NATS is not reachable", {
        subject,
      });
      return;
    }

    const data = this.jsonCodec.encode(this.sign(subject, envelope));
    for (let tries = 0; ; tries += 1) {
      const published = await attempt(() =>
        options?.requireAck ? js.publish(subject, data, { msgID: envelope.id }) : js.publish(subject, data),
      );
      if (published.ok) return;
      const wait = NO_RESPONDERS_RETRY_MS[tries];
      if (!isNoResponders(published.error) || wait === undefined) throw published.error;
      this.logger.warn("publish_no_responders_retrying", { subject, attempt: tries + 1 });
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  private sign(subject: string, envelope: EventEnvelope): EventEnvelope {
    const { bsig: _ignored, ...unsigned } = envelope;
    const secret = this.options.signingSecret;
    if (!secret) {
      if (!this.warnedUnsigned) {
        this.warnedUnsigned = true;
        this.logger.warn("event_signing_secret_unset: publishing unsigned events");
      }
      return unsigned;
    }
    try {
      return signBusEvent(secret, subject, unsigned);
    } catch {
      this.logger.warn(`event_unsignable:${envelope.type}`);
      return unsigned;
    }
  }

  async subscribe(
    subject: string,
    handler: BusHandler,
    consumer?: string,
  ): Promise<() => Promise<void>> {
    const js = await this.getJetStream();
    if (!js || !this.connection) return this.unreachable(subject);

    // Without the consumer name two subscribers to one subject would silently split its messages.
    const durable = [subject, consumer]
      .filter(Boolean)
      .join("_")
      .replace(/[.*>]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "");
    const manager = await this.connection.jetstreamManager();

    if (!(await attempt(() => manager.consumers.info(this.streamName, durable))).ok) {
      await manager.consumers.add(this.streamName, {
        durable_name: durable,
        filter_subject: subject,
        ack_policy: AckPolicy.Explicit,
        deliver_policy: DeliverPolicy.New,
      });
    }

    const jetStreamConsumer = await js.consumers.get(this.streamName, durable);
    const sub = await jetStreamConsumer.consume();

    (async () => {
      for await (const msg of sub) {
        const handled = await attempt(async () => {
          await handler(this.jsonCodec.decode(msg.data), { subject: msg.subject });
          msg.ack();
        });
        if (!handled.ok) {
          this.logger.warn("event_handler_failed", { subject, error: errorMessage(handled.error) });
          if (msg.info.redeliveryCount >= MAX_DELIVERIES) msg.term();
          else msg.nak(REDELIVERY_DELAY_MS);
        }
      }
    })();

    return async () => sub.stop();
  }

  async subscribeEveryInstance(
    subject: string,
    handler: BusHandler,
  ): Promise<() => Promise<void>> {
    await this.getJetStream();
    if (!this.connection) return this.unreachable(subject);
    const sub = this.connection.subscribe(subject);
    (async () => {
      for await (const msg of sub) {
        const handled = await attempt(() => handler(this.jsonCodec.decode(msg.data), { subject: msg.subject }));
        if (!handled.ok) this.logger.warn("event_handler_failed", { subject, error: errorMessage(handled.error) });
      }
    })();
    return async () => sub.unsubscribe();
  }

  async publishEveryInstance<TData extends Record<string, unknown>>(
    subject: string,
    envelope: EventEnvelope<TData>,
  ): Promise<void> {
    await this.getJetStream();
    if (!this.connection) throw new Error("NATS is not reachable");
    this.connection.publish(subject, this.jsonCodec.encode(this.sign(subject, envelope)));
    await this.connection.flush();
  }

  async isReady(): Promise<boolean> {
    const js = await this.getJetStream();
    return !!js && !!this.connection && !this.connection.isClosed();
  }

  /** A subscriber that silently gets nothing is worse than a pod that restarts until NATS is back. */
  private unreachable(subject: string): () => Promise<void> {
    if (!this.options.optional) throw new Error(`NATS is not reachable; cannot subscribe to ${subject}`);
    this.logger.warn("Skipping subscribe because NATS is not reachable", { subject });
    return NO_UNSUBSCRIBE;
  }

  private getJetStream(): Promise<JetStreamClient | null> {
    this.connecting ??= this.connect().then((js) => {
      if (!js) this.connecting = null;
      return js;
    });
    return this.connecting;
  }

  // Never rejects: a failed connection is logged and answered with null.
  private connect(): Promise<JetStreamClient | null> {
    return orFallback(async () => {
      this.connection = await connect({
        ...natsServer(this.natsUrl),
        ...natsLogin(this.credentials),
        maxReconnectAttempts: -1,
        reconnectTimeWait: 2_000,
        // A required bus waits for NATS at startup; an optional one (dev, tests) fails fast and runs without it.
        waitOnFirstConnect: !this.options.optional,
      });
      const jetstream = this.connection.jetstream();
      await this.ensureStream();
      this.logger.log("Connected to NATS JetStream", {
        natsUrl: this.natsUrl,
        stream: this.streamName,
      });
      return jetstream;
    }, null, (error) => this.logger.warn("NATS connection failed", { error: errorMessage(error) }));
  }

  private async ensureStream() {
    if (!this.connection) return;
    const manager = await this.connection.jetstreamManager();
    if ((await attempt(() => manager.streams.info(this.streamName))).ok) return;
    if (!(await attempt(() => manager.streams.add({ name: this.streamName, subjects: ["tm.*.>"] }))).ok) {
      // The notification stream owns tm.*.notification.>, so list the other domains as services-go does.
      await manager.streams.add({ name: this.streamName, subjects: MAIN_STREAM_DOMAINS.map((domain) => `tm.*.${domain}.>`) });
    }
  }
}
