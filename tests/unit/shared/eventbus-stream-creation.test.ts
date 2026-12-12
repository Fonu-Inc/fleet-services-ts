import { describe, expect, it, vi } from "vitest";
import { NatsJetStreamEventBus, type EventEnvelope } from "@shared/eventbus";

const add = vi.fn();

vi.mock("nats", async (importOriginal) => {
  const original = await importOriginal<typeof import("nats")>();
  const connection = {
    jetstream: () => ({ publish: async () => ({}) }),
    jetstreamManager: async () => ({ streams: { info: async () => { throw new Error("stream not found"); }, add } }),
    isClosed: () => false,
  };
  return { ...original, connect: vi.fn(async () => connection) };
});

const envelope: EventEnvelope = { id: "e1", type: "tenant.suspended", version: 1, occurred_at: "2026-12-12T00:00:00Z", tenant_id: "acme", data: {} };

describe("NatsJetStreamEventBus creating the main stream", () => {
  it("lists the domains instead of tm.*.> when the notification stream already owns its subjects", async () => {
    add.mockRejectedValueOnce(new Error("subjects overlap with an existing stream")).mockResolvedValue({});
    await new NatsJetStreamEventBus({ warn: vi.fn(), log: vi.fn() } as never, "nats://x", "truckmoov_events").publish("tm.acme.tenant.suspended", envelope);

    expect(add).toHaveBeenCalledTimes(2);
    const subjects = add.mock.calls[1][0].subjects as string[];
    expect(subjects).toContain("tm.*.tenant.>");
    expect(subjects).not.toContain("tm.*.>");
    expect(subjects.some((subject) => subject.startsWith("tm.*.notification"))).toBe(false);
  });
});
