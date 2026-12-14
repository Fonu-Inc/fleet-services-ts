import type { BusHandler } from "./bus-signature";
import type { EventEnvelope } from "./event-envelope";

export interface EventBus {
  publish<TData extends Record<string, unknown>>(
    subject: string,
    envelope: EventEnvelope<TData>,
    options?: { requireAck: boolean },
  ): Promise<void>;
  /** @param consumer Required when a subject has several subscribers, or they split one durable consumer's messages. */
  subscribe(
    subject: string,
    handler: BusHandler,
    consumer?: string,
  ): Promise<() => Promise<void>>;
  /** Every running instance gets every message and nothing is kept: for cache drops, not once-only work. */
  subscribeEveryInstance?(
    subject: string,
    handler: BusHandler,
  ): Promise<() => Promise<void>>;
  /** Sends to every instance's subscribeEveryInstance, outside the stream; nothing is kept. */
  publishEveryInstance?<TData extends Record<string, unknown>>(
    subject: string,
    envelope: EventEnvelope<TData>,
  ): Promise<void>;
  isReady(): Promise<boolean>;
}

export const EVENT_BUS = Symbol("EVENT_BUS");
