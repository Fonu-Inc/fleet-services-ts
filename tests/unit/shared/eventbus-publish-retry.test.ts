import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NatsJetStreamEventBus, type EventEnvelope } from "@shared/eventbus";

const publish = vi.fn();

vi.mock("nats", async (importOriginal) => {
  const original = await importOriginal<typeof import("nats")>();
  const connection = {
    jetstream: () => ({ publish }),
    jetstreamManager: async () => ({ streams: { info: async () => ({}) } }),
    isClosed: () => false,
  };
  return { ...original, connect: vi.fn(async () => connection) };
});

const envelope: EventEnvelope = { id: "e1", type: "notification.send", version: 1, occurred_at: "2026-12-12T00:00:00Z", tenant_id: "acme", data: {} };
const noResponders = Object.assign(new Error("503"), { code: "503" });

function bus() {
  return new NatsJetStreamEventBus({ warn: vi.fn(), log: vi.fn() } as never, "nats://x", "s");
}

describe("NatsJetStreamEventBus publish when no stream answers", () => {
  beforeEach(() => {
    publish.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("retries until a stream takes the message", async () => {
    publish.mockRejectedValueOnce(noResponders).mockRejectedValueOnce(noResponders).mockResolvedValue({});
    const sent = bus().publish("tm.acme.notification.send", envelope);
    await vi.runAllTimersAsync();
    await expect(sent).resolves.toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(3);
  });

  it("gives up after the last retry", async () => {
    publish.mockRejectedValue(noResponders);
    const sent = bus().publish("tm.acme.notification.send", envelope);
    const outcome = expect(sent).rejects.toBe(noResponders);
    await vi.runAllTimersAsync();
    await outcome;
    expect(publish).toHaveBeenCalledTimes(4);
  });

  it("does not retry other failures", async () => {
    const other = Object.assign(new Error("permissions"), { code: "PERMISSIONS_VIOLATION" });
    publish.mockRejectedValue(other);
    await expect(bus().publish("tm.acme.notification.send", envelope)).rejects.toBe(other);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
