import { describe, expect, it } from "vitest";
import { KycCircuitBreaker } from "@auth/kyc/application/circuit-breaker";
import { createKycRegistry } from "@auth/kyc/application/create-kyc-registry";
import { KycProviderRegistry } from "@auth/kyc/application/kyc-provider-registry";
import type {
  KybCheckResult,
  KybVerificationCheck,
  KycCheckQuery,
} from "@auth/kyc/domain/kyc";
import type { KycProvider, KycProviderFailure, KycProviderName, KycProviderOutcome } from "@auth/kyc/domain/provider";
import { InMemoryKycAuditRepository } from "@auth/kyc/infrastructure/persistence/in-memory-kyc-audit.repository";
import { KYC_PROVIDER_REGISTRATIONS, buildKycProviders } from "@auth/kyc/infrastructure/kyb/provider-catalogue";

const CAC = {
  rcNumber: "RC1234567",
  organizationName: "Arne Logistics Ltd",
};

function result(
  provider: string,
  verdict: KybCheckResult["verdict"],
  check: KybVerificationCheck = "cac_registration",
): KybCheckResult {
  return {
    check,
    verdict,
    reference: "RC1234567",
    summary: `${provider} said ${verdict}`,
    fields: [],
    provider,
    checkedAt: new Date(),
  };
}

type Stub = KycProvider & { calls: KybVerificationCheck[] };

function stub(
  name: string,
  outcome: KycProviderOutcome | (() => KycProviderOutcome),
  options: { supports?: boolean; configured?: boolean } = {},
): Stub {
  const calls: KybVerificationCheck[] = [];
  return {
    name: name as KycProviderName,
    configured: options.configured ?? true,
    calls,
    supports: () => options.supports ?? true,
    async verify(check: KybVerificationCheck, _query: KycCheckQuery) {
      calls.push(check);
      return typeof outcome === "function" ? outcome() : outcome;
    },
  };
}

const failed = (reason: KycProviderFailure): KycProviderOutcome => ({ kind: "failed", reason });
const answered = (provider: string, verdict: KybCheckResult["verdict"]): KycProviderOutcome => ({
  kind: "answered",
  result: result(provider, verdict),
});

function harness(
  providers: KycProvider[],
  options: { clock?: { now(): number } } = {},
) {
  const audit = new InMemoryKycAuditRepository();
  const logs: string[] = [];
  const clock = options.clock ?? { now: () => 1_000 };
  const registry = new KycProviderRegistry({
    providers,
    audit,
    breaker: new KycCircuitBreaker(clock),
    clock,
    logger: {
      debug: (line) => logs.push(line),
      log: (line) => logs.push(line),
      warn: (line) => logs.push(line),
    },
  });
  return { registry, audit, logs };
}

function config(
  overrides: { order?: string; qoreid?: boolean; dojah?: boolean } = {},
): never {
  const qoreid = overrides.qoreid !== false;
  const dojah = overrides.dojah !== false;
  return {
    kyb: {
      qoreid: {
        baseUrl: "https://qoreid.test",
        clientId: qoreid ? "id" : "",
        secret: qoreid ? "secret" : "",
      },
      dojah: {
        baseUrl: "https://dojah.test",
        appId: dojah ? "app" : "",
        secretKey: dojah ? "key" : "",
      },
    },
    kyc: {
      providerOrder: (overrides.order ?? "qoreid,dojah").split(","),
      providerTimeoutMs: 10_000,
    },
  } as never;
}

describe("Provider failover", () => {
  for (const reason of ["timeout", "http_5xx", "http_429", "network", "token_error"] as const) {
    it(`moves to the next provider on ${reason}`, async () => {
      const first = stub("first", failed(reason));
      const second = stub("second", answered("second", "match"));
      const { registry, audit } = harness([first, second]);

      const answer = await registry.verifyCacRegistration(CAC);

      expect(answer.verdict).toBe("match");
      expect(answer.provider).toBe("second");
      expect(second.calls).toEqual(["cac_registration"]);
      expect(audit.entries.map((entry) => `${entry.provider}:${entry.outcome}`)).toEqual([
        "first:failed",
        "second:answered",
      ]);
      expect(audit.entries[0].reason).toBe(reason);
    });
  }

  for (const verdict of ["match", "mismatch", "not_found"] as const) {
    it(`does not fail over after an answer, even a ${verdict}`, async () => {
      const first = stub("first", answered("first", verdict));
      const second = stub("second", answered("second", "match"));
      const { registry } = harness([first, second]);

      const answer = await registry.verifyCacRegistration(CAC);

      expect(answer.verdict).toBe(verdict);
      expect(answer.provider).toBe("first");
      expect(second.calls).toHaveLength(0);
    });
  }

  it("does not fail over when a provider refuses the input itself", async () => {
    const first = stub("first", failed("client_error"));
    const second = stub("second", answered("second", "match"));
    const { registry, audit } = harness([first, second]);

    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.verdict).toBe("unavailable");
    expect(answer.provider).toBe("first");
    expect(second.calls).toHaveLength(0);
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]).toMatchObject({
      provider: "first",
      outcome: "failed",
      reason: "client_error",
      verdict: null,
    });
  });

  it("does not count a refusal against the breaker", async () => {
    const first = stub("first", failed("client_error"));
    const { registry } = harness([first]);

    for (let i = 0; i < 6; i += 1) await registry.verifyCacRegistration(CAC);

    // Six refusals and still asked: the input was bad, not the provider.
    expect(first.calls).toHaveLength(6);
  });

  it("skips a provider that does not answer the check, without an audit row", async () => {
    const first = stub("first", answered("first", "match"), { supports: false });
    const second = stub("second", answered("second", "match"));
    const { registry, audit } = harness([first, second]);

    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.provider).toBe("second");
    expect(first.calls).toHaveLength(0);
    // A fixed capability says nothing about this call, so only the answer is audited.
    expect(audit.entries.map((entry) => entry.provider)).toEqual(["second"]);
  });

  it("is unavailable when every provider fails", async () => {
    const first = stub("first", failed("timeout"));
    const second = stub("second", failed("http_5xx"));
    const { registry, audit } = harness([first, second]);

    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.verdict).toBe("unavailable");
    expect(answer.provider).toBe("none");
    expect(audit.entries.map((entry) => entry.reason)).toEqual(["timeout", "http_5xx"]);
  });

  it("is unavailable when no provider answers the check at all", async () => {
    const { registry, audit } = harness([stub("first", answered("first", "match"), { supports: false })]);

    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.verdict).toBe("unavailable");
    expect(answer.provider).toBe("none");
    expect(audit.entries[audit.entries.length - 1]).toMatchObject({
      provider: "none",
      outcome: "skipped",
      reason: "no_provider_supports_check",
    });
  });

  it("records the reference masked and keeps the identifier on the result", async () => {
    const { registry, audit } = harness([stub("first", answered("first", "match"))]);

    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.reference).toBe("RC1234567");
    expect(audit.entries[0].providerReference).toBe("*****4567");
  });

  it("carries the call context into the audit row, for PR 2 to fill", async () => {
    const { registry, audit } = harness([stub("first", answered("first", "match"))]);

    await registry.verifyCacRegistration(CAC, {
      verificationId: "verification-1",
      subjectType: "application",
      subjectId: "application-1",
    });

    expect(audit.entries[0]).toMatchObject({
      verificationId: "verification-1",
      subjectType: "application",
      subjectId: "application-1",
    });
  });

  it("leaves the nullable columns null when no context is given", async () => {
    const { registry, audit } = harness([stub("first", answered("first", "match"))]);

    await registry.verifyCacRegistration(CAC);

    expect(audit.entries[0]).toMatchObject({
      verificationId: null,
      subjectType: null,
      subjectId: null,
    });
  });
});

describe("Breaker and the active provider", () => {
  function advanceable(start = 1_000) {
    let now = start;
    return { clock: { now: () => now }, advance: (ms: number) => (now += ms) };
  }

  it("opens after five failures and audits the switch away from it", async () => {
    const { clock } = advanceable();
    const first = stub("first", failed("timeout"));
    const second = stub("second", answered("second", "match"));
    const { registry, audit, logs } = harness([first, second], { clock });

    for (let i = 0; i < 5; i += 1) {
      expect((await registry.verifyCacRegistration(CAC)).provider).toBe("second");
    }
    expect(logs).toContain("kyc_breaker_opened:first:cac_registration");

    await registry.verifyCacRegistration(CAC);

    const switched = audit.entries.filter((entry) => entry.event === "switch");
    expect(switched).toHaveLength(1);
    expect(switched[0]).toMatchObject({
      provider: "second",
      outcome: "skipped",
      reason: "breaker_open:first",
      check: null,
    });
    expect(logs.some((line) => line.startsWith("kyc_provider_switched:first->second"))).toBe(true);
  });

  it("stops asking a provider whose breaker is open", async () => {
    const { clock } = advanceable();
    const first = stub("first", failed("timeout"));
    const second = stub("second", answered("second", "match"));
    const { registry, audit } = harness([first, second], { clock });

    for (let i = 0; i < 5; i += 1) await registry.verifyCacRegistration(CAC);
    await registry.verifyCacRegistration(CAC);

    expect(first.calls).toHaveLength(5);
    expect(
      audit.entries.some(
        (entry) => entry.provider === "first" && entry.reason === "breaker_open",
      ),
    ).toBe(true);
  });

  it("returns to the leading provider once its trial succeeds", async () => {
    const { clock, advance } = advanceable();
    let failing = true;
    const first = stub("first", () => (failing ? failed("timeout") : answered("first", "match")));
    const second = stub("second", answered("second", "match"));
    const { registry, audit } = harness([first, second], { clock });

    for (let i = 0; i < 5; i += 1) await registry.verifyCacRegistration(CAC);
    await registry.verifyCacRegistration(CAC);

    failing = false;
    advance(120_000);
    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.provider).toBe("first");
    const switches = audit.entries.filter((entry) => entry.event === "switch");
    expect(switches[switches.length - 1]).toMatchObject({
      provider: "first",
      reason: "breaker_closed:second",
    });
  });
});

describe("Registration from configuration", () => {
  it("orders providers by KYC_PROVIDER_ORDER", () => {
    expect(buildKycProviders(config()).map((provider) => provider.name)).toEqual([
      "qoreid",
      "dojah",
    ]);
    expect(buildKycProviders(config({ order: "dojah,qoreid" })).map((p) => p.name)).toEqual([
      "dojah",
      "qoreid",
    ]);
  });

  it("registers only the providers whose keys are set", () => {
    expect(buildKycProviders(config({ qoreid: false })).map((p) => p.name)).toEqual(["dojah"]);
    expect(buildKycProviders(config({ dojah: false })).map((p) => p.name)).toEqual(["qoreid"]);
    expect(buildKycProviders(config({ qoreid: false, dojah: false }))).toEqual([]);
  });

  it("puts a provider the order does not name after the ones it does", () => {
    const extra = {
      name: "extra" as KycProviderName,
      create: () => stub("extra", answered("extra", "match")),
    };
    const names = buildKycProviders(config({ order: "dojah" }), [
      ...KYC_PROVIDER_REGISTRATIONS,
      extra,
    ]).map((provider) => provider.name);

    expect(names).toEqual(["dojah", "qoreid", "extra"]);
  });

  // A new adapter is one catalogue line; the registry is untouched.
  it("uses a provider added as a single registration entry", async () => {
    const fake = stub("fake", answered("fake", "match"));
    const audit = new InMemoryKycAuditRepository();
    const registry = createKycRegistry(config({ order: "fake,qoreid" }), audit, {
      registrations: [
        ...KYC_PROVIDER_REGISTRATIONS,
        { name: "fake" as KycProviderName, create: () => fake },
      ],
      clock: { now: () => 1_000 },
      logger: { debug: () => undefined, log: () => undefined, warn: () => undefined },
    });

    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.provider).toBe("fake");
    expect(fake.calls).toEqual(["cac_registration"]);
    expect(audit.entries[0]).toMatchObject({ provider: "fake", outcome: "answered" });
  });

  it("answers unavailable everywhere when no provider is configured", async () => {
    const audit = new InMemoryKycAuditRepository();
    const registry = createKycRegistry(config({ qoreid: false, dojah: false }), audit, {
      clock: { now: () => 1_000 },
      logger: { debug: () => undefined, log: () => undefined, warn: () => undefined },
    });

    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.verdict).toBe("unavailable");
    expect(answer.provider).toBe("none");
  });
});

describe("A provider that throws, and a misconfigured walk", () => {
  function capture(lines: string[]) {
    return {
      debug: (line: string) => lines.push(line),
      log: (line: string) => lines.push(line),
      warn: (line: string) => lines.push(line),
    };
  }

  it("fails over when an adapter throws, and never logs what it threw", async () => {
    const thrown: KycProvider = {
      name: "thrown" as KycProviderName,
      configured: true,
      supports: () => true,
      async verify() {
        throw new Error("ECONNRESET https://vendor.test/RC1234567");
      },
    };
    const second = stub("second", answered("second", "match"));
    const { registry, audit, logs } = harness([thrown, second]);

    const answer = await registry.verifyCacRegistration(CAC);

    expect(answer.provider).toBe("second");
    expect(audit.entries[0]).toMatchObject({
      provider: "thrown",
      outcome: "failed",
      reason: "network",
    });
    expect(logs).toContain("kyc_provider_threw:thrown:cac_registration");
    expect(logs.join("\n")).not.toContain("ECONNRESET");
  });

  it("reopens a half-open breaker whose trial throws instead of wedging it", async () => {
    let now = 1_000;
    const clock = { now: () => now };
    const thrown: KycProvider = {
      name: "thrown" as KycProviderName,
      configured: true,
      supports: () => true,
      async verify() {
        throw new Error("boom");
      },
    };
    const { registry } = harness([thrown], { clock });

    for (let i = 0; i < 5; i += 1) await registry.verifyCacRegistration(CAC);

    now += 120_000;
    // A throwing trial must report a failure, or the breaker stays open to everyone.
    const trial = await registry.verifyCacRegistration(CAC);
    expect(trial.verdict).toBe("unavailable");

    const after = await registry.verifyCacRegistration(CAC);
    expect(after.verdict).toBe("unavailable");
  });

  it("gives back a half-open trial that came back unsupported, so the next call is the trial", async () => {
    let now = 1_000;
    const clock = { now: () => now };
    let current: KycProviderOutcome = failed("timeout");
    const flaky = stub("flaky", () => current);
    const { registry } = harness([flaky], { clock });

    for (let i = 0; i < 5; i += 1) await registry.verifyCacRegistration(CAC);

    now += 120_000;
    // Nothing was asked, so this trial proves nothing, but it must not keep the claim.
    current = { kind: "unsupported" };
    const trial = await registry.verifyCacRegistration(CAC);
    expect(trial.verdict).toBe("unavailable");

    const callsBefore = flaky.calls.length;
    current = answered("flaky", "match");
    const after = await registry.verifyCacRegistration(CAC);

    expect(flaky.calls.length).toBe(callsBefore + 1);
    expect(after.provider).toBe("flaky");
  });

  it("closes a half-open breaker whose trial is refused as a client error", async () => {
    let now = 1_000;
    const clock = { now: () => now };
    let current: KycProviderOutcome = failed("timeout");
    const flaky = stub("flaky", () => current);
    const { registry } = harness([flaky], { clock });

    for (let i = 0; i < 5; i += 1) await registry.verifyCacRegistration(CAC);

    now += 120_000;
    current = failed("client_error");
    await registry.verifyCacRegistration(CAC);

    // One more failure would reopen a half-open breaker, but not a closed one.
    current = failed("timeout");
    await registry.verifyCacRegistration(CAC);

    const callsBefore = flaky.calls.length;
    current = answered("flaky", "match");
    const after = await registry.verifyCacRegistration(CAC);

    expect(flaky.calls.length).toBe(callsBefore + 1);
    expect(after.provider).toBe("flaky");
  });

  it("warns at startup about an order name no provider answers", () => {
    const logs: string[] = [];

    createKycRegistry(config({ order: "qoreid,typo" }), new InMemoryKycAuditRepository(), {
      clock: { now: () => 1_000 },
      logger: capture(logs),
    });

    expect(logs).toContain("kyc_provider_order_unknown:typo:known=qoreid,dojah");
  });

  it("warns at startup when no provider is configured at all", () => {
    const logs: string[] = [];

    createKycRegistry(
      config({ qoreid: false, dojah: false }),
      new InMemoryKycAuditRepository(),
      { clock: { now: () => 1_000 }, logger: capture(logs) },
    );

    expect(logs).toContain("kyc_no_providers_configured:order=qoreid,dojah");
  });
});
