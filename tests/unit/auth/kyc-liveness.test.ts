import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfigService } from "@shared/config";
import { KycCircuitBreaker, BREAKER_FAILURE_THRESHOLD } from "@auth/kyc/application/circuit-breaker";
import { LivenessSessions } from "@auth/kyc/application/liveness-sessions";
import { KycProviderName } from "@auth/kyc/domain/provider";
import { livenessStanding, type LivenessProvider, type LivenessResult, type LivenessStatus, type StoredLivenessSession } from "@auth/kyc/domain/liveness";
import { InMemoryLivenessSessionRepository } from "@auth/kyc/infrastructure/persistence/in-memory-liveness-session.repository";
import { DojahLivenessAdapter, dojahResult } from "@auth/kyc/infrastructure/liveness/dojah-liveness.adapter";
import { heldToKyc } from "@auth/kyc/domain/liveness-verdict";
import { QoreIdLivenessAdapter, qoreIdResult } from "@auth/kyc/infrastructure/liveness/qoreid-liveness.adapter";
import { buildLivenessProviders } from "@auth/kyc/infrastructure/liveness/liveness-catalogue";
import { OwnerOperatorLivenessUseCases } from "@auth/onboarding/application/use-cases/owner-operator-liveness.use-cases";
import { SubmitOnboardingApplicationUseCase } from "@auth/onboarding/application/use-cases/submit-onboarding-application.use-case";
import { OnboardingValidationError } from "@auth/onboarding/domain/onboarding-application.validation";
import { ApplicationNotEditableError } from "@auth/onboarding/domain/onboarding-application.support";

const SUBJECT = { type: "application" as const, id: "app-1" };
const IDENTITY = { identificationType: "nin", identificationNumber: "12345678901" };

function fakeProvider(name: KycProviderName, fail = false) {
  const openSession = vi.fn(async (reference: string) =>
    fail
      ? { kind: "failed" as const, reason: "http_5xx" as const }
      : {
          kind: "ok" as const,
          launch: name === KycProviderName.Dojah
            ? { provider: KycProviderName.Dojah as const, appId: "a", publicKey: "p", widgetId: "w", referenceId: reference, idType: null, idNumber: null }
            : { provider: KycProviderName.QoreId as const, token: `t-${openSession.mock.calls.length}`, customerReference: reference, productCode: "liveness_nin", expiresAt: null, idType: null, idNumber: null },
        });
  const webhook: { next: LivenessResult | null } = { next: null };
  const provider: LivenessProvider = {
    name,
    configured: true,
    openSession,
    fetchResult: vi.fn(async () => null),
    parseWebhook: () => (webhook.next ? { kind: "result", result: webhook.next } : { kind: "invalid" }),
  };
  return { provider, openSession, webhook };
}

const passed = (reference: string): LivenessResult => ({ reference, status: "passed", livenessScore: 98, matchScore: 91, reason: null, face: "matched", checkedId: null });

describe("liveness sessions", () => {
  let repo: InMemoryLivenessSessionRepository;
  let breaker: KycCircuitBreaker;

  beforeEach(() => {
    repo = new InMemoryLivenessSessionRepository();
    breaker = new KycCircuitBreaker();
  });

  const openBreaker = (name: string) => {
    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD; i++) breaker.failure(name);
  };

  it("leads with the first provider in order and moves on when its breaker opens", () => {
    const qore = fakeProvider(KycProviderName.QoreId);
    const dojah = fakeProvider(KycProviderName.Dojah);
    const sessions = new LivenessSessions([qore.provider, dojah.provider], repo, breaker);
    expect(sessions.lead()?.name).toBe(KycProviderName.QoreId);
    openBreaker(KycProviderName.QoreId);
    expect(sessions.lead()?.name).toBe(KycProviderName.Dojah);
  });

  it("reuses a pending session while its provider leads, with a fresh token each start", async () => {
    const qore = fakeProvider(KycProviderName.QoreId);
    const sessions = new LivenessSessions([qore.provider], repo, breaker);
    const first = await sessions.open(SUBJECT, IDENTITY);
    const second = await sessions.open(SUBJECT, IDENTITY);
    expect(second.session.id).toBe(first.session.id);
    expect(qore.openSession).toHaveBeenNthCalledWith(2, first.session.reference, IDENTITY);
    expect(second.launch).toMatchObject({ provider: "qoreid", token: "t-2" });
  });

  it("opens a new session with the next provider after a switch, and still takes the earlier provider's late result", async () => {
    const qore = fakeProvider(KycProviderName.QoreId);
    const dojah = fakeProvider(KycProviderName.Dojah);
    const sessions = new LivenessSessions([qore.provider, dojah.provider], repo, breaker);
    const first = await sessions.open(SUBJECT, IDENTITY);
    openBreaker(KycProviderName.QoreId);

    const second = await sessions.open(SUBJECT, IDENTITY);
    expect(second.session.id).not.toBe(first.session.id);
    expect(second.session.provider).toBe(KycProviderName.Dojah);
    expect(second.launch).toMatchObject({ provider: "dojah", referenceId: second.session.reference });

    qore.webhook.next = passed(first.session.reference);
    expect(await sessions.receiveWebhook(KycProviderName.QoreId, Buffer.from("{}"), {})).toBe("applied");
    expect((await sessions.status(SUBJECT))?.status).toBe("passed");
    expect((await sessions.open(SUBJECT, IDENTITY)).launch).toBeNull();
  });

  it("fails over to the next provider when the lead cannot open a session", async () => {
    const qore = fakeProvider(KycProviderName.QoreId, true);
    const dojah = fakeProvider(KycProviderName.Dojah);
    const sessions = new LivenessSessions([qore.provider, dojah.provider], repo, breaker);
    expect((await sessions.open(SUBJECT, IDENTITY)).session.provider).toBe(KycProviderName.Dojah);
  });

  it("still polls the earlier provider after a switch", async () => {
    const dojah = fakeProvider(KycProviderName.Dojah);
    const qore = fakeProvider(KycProviderName.QoreId);
    const sessions = new LivenessSessions([dojah.provider, qore.provider], repo, breaker);
    const first = await sessions.open(SUBJECT, IDENTITY);
    openBreaker(KycProviderName.Dojah);
    expect((await sessions.open(SUBJECT, IDENTITY)).session.provider).toBe(KycProviderName.QoreId);
    dojah.provider.fetchResult = async (reference) => (reference === first.session.reference ? passed(reference) : null);
    expect((await sessions.status(SUBJECT))?.status).toBe("passed");
  });

  it.each([
    [["pending", "review"], "review"], [["failed", "review"], "review"], [["review", "passed"], "passed"], [["pending", "failed"], "pending"],
  ] as const)("of %o, newest first, %s stands", (statuses, standing) => {
    const rows = statuses.map((status: LivenessStatus) => ({ status }) as StoredLivenessSession);
    expect(livenessStanding(rows)?.status).toBe(standing);
  });

  it("does not close a provider's breaker by opening a widget that never called it", async () => {
    const dojah = new DojahLivenessAdapter(config());
    let now = 0;
    const timed = new KycCircuitBreaker({ now: () => now });
    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD; i++) timed.failure(KycProviderName.Dojah);
    now = 200_000;
    await new LivenessSessions([dojah], repo, timed).open(SUBJECT, IDENTITY);
    expect(timed.state(KycProviderName.Dojah)).toBe("half_open");
    expect(timed.allow(KycProviderName.Dojah)).toBe(true);
  });

  it("does not count a refused request as an outage", async () => {
    const qore = fakeProvider(KycProviderName.QoreId);
    qore.provider.openSession = async () => ({ kind: "failed", reason: "client_error" });
    const sessions = new LivenessSessions([qore.provider], repo, breaker);
    for (let i = 0; i < BREAKER_FAILURE_THRESHOLD; i++) await expect(sessions.open(SUBJECT, IDENTITY)).rejects.toThrow();
    expect(breaker.state(KycProviderName.QoreId)).toBe("closed");
  });

  it("ignores a provider answering for another provider's session", async () => {
    const qore = fakeProvider(KycProviderName.QoreId);
    const dojah = fakeProvider(KycProviderName.Dojah);
    const sessions = new LivenessSessions([qore.provider, dojah.provider], repo, breaker);
    const { session } = await sessions.open(SUBJECT, IDENTITY);
    dojah.webhook.next = passed(session.reference);
    expect(await sessions.receiveWebhook(KycProviderName.Dojah, Buffer.from("{}"), {})).toBe("ignored");
  });

  it("refuses an unknown provider and ignores a reference nobody holds", async () => {
    const dojah = fakeProvider(KycProviderName.Dojah);
    const sessions = new LivenessSessions([dojah.provider], repo, breaker);
    expect(await sessions.receiveWebhook("smileid", Buffer.from("{}"), {})).toBe("invalid");
    dojah.webhook.next = passed("fpl_unknown");
    expect(await sessions.receiveWebhook(KycProviderName.Dojah, Buffer.from("{}"), {})).toBe("ignored");
  });

  it("never moves a finished verdict", async () => {
    const dojah = fakeProvider(KycProviderName.Dojah);
    const sessions = new LivenessSessions([dojah.provider], repo, breaker);
    const { session } = await sessions.open(SUBJECT, IDENTITY);
    dojah.webhook.next = passed(session.reference);
    await sessions.receiveWebhook(KycProviderName.Dojah, Buffer.from("{}"), {});
    dojah.webhook.next = { ...passed(session.reference), status: "failed" };
    await sessions.receiveWebhook(KycProviderName.Dojah, Buffer.from("{}"), {});
    expect((await repo.findByReference(session.reference))?.status).toBe("passed");
  });
});

const config = (overrides: { dojahSecret?: string; qoreSecret?: string } = {}) =>
  ({
    kyb: {
      dojah: { baseUrl: "https://dojah.test", appId: "app", secretKey: "sk" },
      qoreid: { baseUrl: "https://qoreid.test", clientId: "cid", secret: "cs" },
    },
    liveness: {
      dojah: { publicKey: "pk", widgetId: "wid", webhookSecret: overrides.dojahSecret ?? "dojah-hook" },
      qoreid: { productCode: "liveness_nin", webhookSecret: overrides.qoreSecret ?? "qore-hook" },
    },
    kyc: { providerTimeoutMs: 1000, providerOrder: ["dojah", "qoreid"] },
  }) as unknown as AppConfigService;

describe("liveness provider webhooks", () => {
  it("accepts a Dojah body signed with HMAC-SHA256 of the raw bytes and refuses a bad signature", () => {
    const adapter = new DojahLivenessAdapter(config());
    const raw = Buffer.from(JSON.stringify({
      reference_id: "fpl_1",
      verification_status: "Completed",
      status: true,
      data: { selfie: { status: true, liveness_score: 97, match_score: 92 } },
    }));
    const signature = createHmac("sha256", "dojah-hook").update(raw).digest("hex");
    expect(adapter.parseWebhook(raw, { "x-dojah-signature": signature })).toEqual({
      kind: "result",
      result: { reference: "fpl_1", status: "passed", livenessScore: 97, matchScore: 92, reason: null, face: "matched", checkedId: null },
    });
    expect(adapter.parseWebhook(raw, { "x-dojah-signature": "0".repeat(64) })).toEqual({ kind: "invalid" });
    expect(adapter.parseWebhook(raw, {})).toEqual({ kind: "invalid" });
  });

  it("accepts a QoreID body signed with HMAC-SHA512 and reads a failed face match", () => {
    const adapter = new QoreIdLivenessAdapter(config());
    const raw = Buffer.from(JSON.stringify({
      data: {
        customerReference: "fpl_2",
        status: { status: "verified", state: "complete" },
        summary: { face_verification_check: { match: false, match_score: 40, message: "Face does not match" } },
      },
    }));
    const signature = createHmac("sha512", "qore-hook").update(raw).digest("hex");
    expect(adapter.parseWebhook(raw, { "x-verifyme-signature": signature })).toMatchObject({
      kind: "result",
      result: { reference: "fpl_2", status: "failed", matchScore: 40, reason: "Face does not match" },
    });
    const tampered = Buffer.concat([raw, Buffer.from(" ")]);
    expect(adapter.parseWebhook(tampered, { "x-verifyme-signature": signature })).toEqual({ kind: "invalid" });
  });

  it("lists only providers with every liveness key, in KYC_PROVIDER_ORDER", () => {
    expect(buildLivenessProviders(config()).map((provider) => provider.name)).toEqual(["dojah", "qoreid"]);
    expect(buildLivenessProviders(config({ qoreSecret: "" })).map((provider) => provider.name)).toEqual(["dojah"]);
  });
});

describe("Dojah's completed verdict", () => {
  const body = (extra: object) => ({ verification_status: "Completed", status: true, id_type: "NIN", value: "12345678901",
    data: { selfie: { status: true, data: { liveness_score: 95, match_score: 90 } } }, ...extra });

  it("fails a flow that completed with status false, rather than waiting for ever", () => {
    expect(dojahResult("r", body({ status: false, message: "ID not verified" }))).toMatchObject({ status: "failed", reason: "ID not verified" });
  });

  const selfie = (data: object) => body({ data: { selfie: { status: true, data } } });

  it.each([
    [{ match_score: 90 }, "matched"], [{ match_score: 89.9 }, "unknown"], [{ match_score: 50 }, "unknown"], [{ match_score: 49 }, "not_matched"],
    [{ match_score: 5 }, "not_matched"], [{ match_score: null }, "unknown"], [{}, "unknown"],
    [{ match_score: 70, match: true }, "matched"], [{ match_score: 99, match: false }, "not_matched"],
  ])("reads %o as a face that is %s", (data, face) => {
    expect(dojahResult("r", selfie(data))).toMatchObject({ status: "passed", face });
  });

  it("reports the ID it checked: the registry's record, then the flow's, then the scanned document", () => {
    expect(dojahResult("r", body({})).checkedId).toEqual({ type: "nin", number: "12345678901" });
    const registry = { government_data: { data: { nin: { entity: { nin: "10987654321" } } } } };
    expect(dojahResult("r", body({ data: registry })).checkedId).toEqual({ type: "nin", number: "10987654321" });
    const scanned = { id: { data: { id_data: { document_type: "Driving License", document_number: "ABC123456789" } } } };
    expect(dojahResult("r", body({ id_type: null, value: null, data: scanned })).checkedId).toEqual({ type: "drivers_licence", number: "ABC123456789" });
    expect(dojahResult("r", body({ id_type: "BVN" })).checkedId).toEqual({ type: null, number: "12345678901" });
    expect(dojahResult("r", body({ id_type: null, value: null })).checkedId).toBeNull();
  });
});

describe("QoreID's passed verdict", () => {
  const data = (extra: object) => ({ status: { status: "verified" }, ...extra });

  it("takes only an explicit match, never a score alone", () => {
    const face = (check: object) => qoreIdResult("r", data({ summary: { face_verification_check: check } })).face;
    expect(face({ match: true, match_score: 88 })).toBe("matched");
    expect(face({ match_score: 88 })).toBe("unknown");
    expect(qoreIdResult("r", data({})).face).toBe("unknown");
  });

  it("reports the NIN it checked", () => {
    expect(qoreIdResult("r", data({ nin: { nin: "12345678901" } })).checkedId).toEqual({ type: "nin", number: "12345678901" });
    expect(qoreIdResult("r", data({})).checkedId).toBeNull();
  });
});

describe("the rule that holds a pass to the KYC", () => {
  const nin = { identificationType: "nin", identificationNumber: "12345678901" };
  const licence = { identificationType: "drivers_licence", identificationNumber: "ABC123456789" };
  const ran = (face: LivenessResult["face"], type: string | null, number: string | null): LivenessResult => ({ ...passed("r"), face, checkedId: { type, number } });

  it.each([
    ["the same NIN", nin, ran("matched", "nin", "12345678901"), "passed"],
    ["the same licence written differently", licence, ran("matched", "drivers_licence", "abc-1234 56789"), "passed"],
    ["another NIN", nin, ran("matched", "nin", "99999999999"), "failed"],
    ["another licence", licence, ran("matched", "drivers_licence", "XYZ123456789"), "failed"],
    ["another face", nin, ran("not_matched", "nin", "12345678901"), "failed"],
    ["another NIN and no word on the face", nin, ran("unknown", "nin", "99999999999"), "failed"],
    ["no word on the face", nin, ran("unknown", "nin", "12345678901"), "review"],
    ["a NIN checked for a saved licence", licence, ran("matched", "nin", "12345678901"), "review"],
    ["an ID type we do not know", nin, ran("matched", null, "12345678901"), "review"],
    ["a masked NIN", nin, ran("matched", "nin", "123****8901"), "review"],
    ["no ID reported", nin, { ...passed("r"), checkedId: null }, "review"],
  ] as const)("%s", (_name, saved, result, status) => {
    const held = heldToKyc(result, saved);
    expect(held.status).toBe(status);
    expect(held.reason === null).toBe(status === "passed");
    expect(held.reason ?? "").not.toMatch(/\d{5}/);
  });

  it("leaves a failure as the provider reported it", () => {
    const failed: LivenessResult = { ...ran("unknown", null, null), status: "failed", reason: "Spoof detected" };
    expect(heldToKyc(failed, nin)).toBe(failed);
  });
});

describe("Dojah result polling", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("answers a pending session from Dojah's verification lookup", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      entity: { verification_status: "Failed", status: false, data: { selfie: { status: false, message: "Spoof detected" } } },
    }))));
    const repo = new InMemoryLivenessSessionRepository();
    const sessions = new LivenessSessions([new DojahLivenessAdapter(config())], repo, new KycCircuitBreaker());
    await sessions.open(SUBJECT, IDENTITY);
    expect(await sessions.status(SUBJECT)).toMatchObject({ status: "failed", reason: "Spoof detected" });
  });
});

describe("owner operator liveness gate", () => {
  const app = {
    id: "app-1",
    applicantType: "owner_operator",
    status: "draft",
    identificationType: "nin",
    identificationNumber: "12345678901",
    contactFullName: "Jane Doe",
    organizationName: "Jane Doe",
    reference: "APP-1",
  };
  let sessions: LivenessSessions;
  let mode: "checks" | "pass";

  beforeEach(() => {
    sessions = new LivenessSessions([fakeProvider(KycProviderName.Dojah).provider], new InMemoryLivenessSessionRepository(), new KycCircuitBreaker());
    mode = "checks";
  });

  const kycGate = () => ({ mode: async () => mode }) as never;

  const submit = () => {
    const applications = {
      findDocumentsByApplicationId: async () => [],
      findVehiclesByApplicationId: async () => [],
      findDeviceRequestsByApplicationId: async () => [],
      transitionStatus: async () => false,
      findById: async () => app,
    };
    const useCase = new SubmitOnboardingApplicationUseCase(
      applications as never,
      { resolve: async () => app } as never,
      { findSignatureByApplicationId: async () => ({}) } as never,
      {} as never,
      {} as never,
      { availability: async () => ({ tracked: false, availableQuantity: 0 }) } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      kycGate(),
      undefined,
      sessions,
    );
    vi.spyOn(useCase as unknown as { assertComplete: () => void }, "assertComplete").mockImplementation(() => undefined);
    return useCase.execute("app-1", "token");
  };

  it("refuses to submit an owner operator without a passed liveness check", async () => {
    await expect(submit()).rejects.toSatisfy((error: unknown) => error instanceof OnboardingValidationError && error.field === "liveness");
    await sessions.open(SUBJECT, IDENTITY);
    await expect(submit()).rejects.toSatisfy((error: unknown) => error instanceof OnboardingValidationError && error.field === "liveness");
  });

  it("lets the submit through once liveness passed", async () => {
    const { session } = await sessions.open(SUBJECT, IDENTITY);
    (sessions as unknown as { providers: { parseWebhook: unknown }[] }).providers[0]!.parseWebhook = () => ({ kind: "result", result: passed(session.reference) });
    await sessions.receiveWebhook(KycProviderName.Dojah, Buffer.from("{}"), {});
    await expect(submit()).rejects.toBeInstanceOf(ApplicationNotEditableError);
  });

  it("skips liveness when KYC is switched off to pass, at submit and at start", async () => {
    mode = "pass";
    await expect(submit()).rejects.toBeInstanceOf(ApplicationNotEditableError);
    const useCases = new OwnerOperatorLivenessUseCases({ resolve: async () => app } as never, sessions, kycGate());
    const opened = await useCases.open("app-1", "token");
    expect(opened.data).toMatchObject({ status: "passed", provider: null, launch: null });
  });

  it("asks for the ID card first", async () => {
    const idChecks = { latestForApplication: async () => null };
    const useCases = new OwnerOperatorLivenessUseCases({ resolve: async () => app } as never, sessions, kycGate(), idChecks as never);
    await expect(useCases.open("app-1", "token")).rejects.toSatisfy(
      (error: unknown) => error instanceof OnboardingValidationError && error.field === "identification_card",
    );
  });

  it("opens the widget once the ID card passed or is in review", async () => {
    const idChecks = { latestForApplication: async () => ({ outcome: "review", verifiedAt: null }) };
    const useCases = new OwnerOperatorLivenessUseCases({ resolve: async () => app } as never, sessions, kycGate(), idChecks as never);
    const opened = await useCases.open("app-1", "token");
    expect(opened.data).toMatchObject({ status: "pending", provider: "dojah", launch: { provider: "dojah" } });
  });
});
