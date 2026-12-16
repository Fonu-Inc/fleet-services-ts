import { describe, expect, it } from "vitest";
import { KycResultListeners, KycVerifications, type KycVerification } from "@auth/kyc";
import { InMemoryKycVerificationRepository } from "@auth/kyc/infrastructure/persistence/in-memory-kyc-verification.repository";

/** A registry that records every call: a paused verification must never reach one. */
function registries() {
  const calls: string[] = [];
  const proxy = new Proxy({}, {
    get: (_target, name) => async () => {
      calls.push(String(name));
      throw new Error("registry stub");
    },
  });
  return { calls, proxy };
}

async function harness() {
  const repository = new InMemoryKycVerificationRepository();
  const listeners = new KycResultListeners();
  const state = { paused: true };
  listeners.register({ subjectType: "installer", onFinal: async () => undefined, paused: async () => state.paused });
  const r = registries();
  const engine = new KycVerifications(repository, r.proxy as never, {} as never, {} as never, listeners);
  await repository.create({
    id: "v-1", idempotencyKey: "k-1", subjectType: "installer", subjectId: "inst-1", checks: ["identity"],
    identificationType: "nin", identificationNumber: "12345678901", contactFullName: "John Doe",
  } as never, new Date());
  const claimAt = (offsetMs: number) => repository.claimDue(new Date(Date.now() + offsetMs), 1, 300_000);
  return { repository, engine, state, calls: r.calls, claimAt };
}

describe("KycVerifications while its KYC flag is off", () => {
  it("calls no provider, keeps the row where it was and gives the attempt back", async () => {
    const h = await harness();
    const [claimed] = await h.claimAt(0);
    expect(claimed.attempts).toBe(1);

    await h.engine.run(claimed);

    const row = (await h.repository.findById("v-1")) as KycVerification;
    expect(h.calls).toEqual([]);
    expect(row).toMatchObject({ state: "queued", attempts: 0, leaseUntil: null });
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("never spends the retry budget, however long the pause lasts", async () => {
    const h = await harness();
    for (let tick = 1; tick <= 10; tick += 1) {
      const [claimed] = await h.claimAt(tick * 60_000);
      await h.engine.run(claimed);
    }

    expect((await h.repository.findById("v-1"))!.attempts).toBe(0);
    expect(h.calls).toEqual([]);
  });

  it("picks the check up where it stopped once switched back on", async () => {
    const h = await harness();
    await h.engine.run((await h.claimAt(0))[0]);

    h.state.paused = false;
    const [resumed] = await h.claimAt(60_000);
    await h.engine.run(resumed);

    expect(resumed.attempts).toBe(1);
    expect(h.calls.length).toBeGreaterThan(0);
  });

  it("holds the row when the switch cannot be read", async () => {
    const h = await harness();
    const listeners = new KycResultListeners();
    listeners.register({
      subjectType: "installer", onFinal: async () => undefined,
      paused: async () => { throw new Error("flags table unreachable"); },
    });
    const engine = new KycVerifications(h.repository, registries().proxy as never, {} as never, {} as never, listeners);

    await engine.run((await h.claimAt(0))[0]);

    expect((await h.repository.findById("v-1"))!).toMatchObject({ state: "queued", attempts: 0 });
  });
});
