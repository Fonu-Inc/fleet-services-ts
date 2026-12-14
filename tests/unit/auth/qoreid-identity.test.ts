import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QoreIdKybAdapter } from "@auth/kyc/infrastructure/kyb/qoreid-kyb.adapter";
import { validateIdentificationType } from "@auth/onboarding/domain/onboarding-application.validation";
import { ONBOARDING_IDENTIFICATION_TYPES } from "@auth/onboarding/domain/onboarding-application.repository";
import type { KycIdentificationType } from "@auth/kyc/domain/kyc";

const configured = {
  kyb: { qoreid: { baseUrl: "https://qoreid.test", clientId: "id", secret: "s" } },
  kyc: { providerTimeoutMs: 10_000 },
};

type Call = { url: string; method: string; body: Record<string, string> | null };

function reply(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  };
}

function stubVendor(answers: Record<string, unknown | null>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { method: string; body?: string }) => {
      if (url.endsWith("/token")) {
        return reply(200, { accessToken: "tok", expiresIn: 3600 });
      }
      calls.push({ url, method: init.method, body: init.body === undefined ? null : JSON.parse(init.body) });
      const key = Object.keys(answers).find((path) => url.includes(path));
      const answer = key ? answers[key] : null;
      return answer === null ? reply(500, {}) : reply(200, answer);
    }),
  );
  return calls;
}

function adapter(config: object = configured) {
  return Reflect.construct(QoreIdKybAdapter, [config]) as QoreIdKybAdapter;
}

const query = (identificationType: KycIdentificationType, contactFullName = "Ada Obi") => ({
  identificationType,
  identificationNumber: "A10000001",
  contactFullName,
});

/** An answered result, so tests that expect an answer say so once. */
async function answered(identificationType: KycIdentificationType, contactFullName?: string) {
  const outcome = await adapter().verify(
    "identity",
    query(identificationType, contactFullName),
  );
  if (outcome.kind !== "answered") {
    throw new Error(`expected an answer, got ${outcome.kind}`);
  }
  return outcome.result;
}

describe("QoreID identity check", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("asks the driver-license endpoint for a driver's licence", async () => {
    const calls = stubVendor({
      "identities/driver-license/": { drivers_license: { firstname: "Ada", lastname: "Obi" } },
    });

    const result = await answered("drivers_licence");

    expect(calls[0].url).toBe("https://qoreid.test/v1/ng/identities/driver-license/A10000001");
    expect(calls[0].body).toEqual({ firstname: "Ada", lastname: "Obi" });
    expect(result).toMatchObject({ check: "identity", verdict: "match", provider: "qoreid" });
  });

  it("asks the passport endpoint for a passport", async () => {
    const calls = stubVendor({
      "identities/passport/": { passport: { firstname: "Ada", lastname: "Obi", middlename: "Grace" } },
    });

    const result = await answered("passport", "Ada Grace Obi");

    expect(calls[0].url).toBe("https://qoreid.test/v1/ng/identities/passport/A10000001");
    expect(calls[0].body).toEqual({ firstname: "Ada", middlename: "Grace", lastname: "Obi" });
    expect(result.verdict).toBe("match");
  });

  it("still fails when the registry has a middle name the applicant did not type", async () => {
    stubVendor({
      "identities/passport/": { passport: { firstname: "Ada", lastname: "Obi", middlename: "Grace" } },
    });

    const result = await answered("passport", "Ada Obi");

    expect(result.verdict).toBe("mismatch");
  });

  it("still answers NIN", async () => {
    const calls = stubVendor({ "identities/nin/": { nin: { firstname: "Ada", lastname: "Obi" } } });

    const result = await answered("nin");

    expect(calls[0].url).toContain("identities/nin/A10000001");
    expect(result.verdict).toBe("match");
  });

  it("contradicts a different name on the record", async () => {
    stubVendor({ "identities/passport/": { passport: { firstname: "Chinedu", lastname: "Eze" } } });

    const result = await answered("passport");

    expect(result.verdict).toBe("mismatch");
    expect(result.fields[0].matched).toBe(false);
  });

  it("reports not_found when the registry holds no record", async () => {
    stubVendor({ "identities/driver-license/": { drivers_license: {} } });

    const result = await answered("drivers_licence");

    expect(result.verdict).toBe("not_found");
  });

  // A failure the registry can fail over from, never a refusal verdict.
  it("reports a failure, not a verdict, when the vendor does not answer", async () => {
    stubVendor({ "identities/passport/": null });

    const outcome = await adapter().verify("identity", query("passport"));

    expect(outcome).toEqual({ kind: "failed", reason: "http_5xx" });
  });

  it("does not support a type it has no endpoint for", async () => {
    const calls = stubVendor({});

    const outcome = await adapter().verify("identity", query("voters_card" as never));

    expect(outcome).toEqual({ kind: "unsupported" });
    expect(calls).toHaveLength(0);
  });

  it("reports itself unconfigured without credentials, so it is never registered", () => {
    const unconfigured = adapter({
      kyb: { qoreid: { baseUrl: "https://qoreid.test", clientId: "", secret: "" } },
      kyc: { providerTimeoutMs: 10_000 },
    });

    expect(unconfigured.configured).toBe(false);
  });

  it("does not take an inherited object property for an ID type", () => {
    expect(adapter().supports("identity", query("constructor" as never))).toBe(false);
  });
});

describe("QoreID failure classification", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  function statuses(status: number) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/token")
          ? reply(200, { accessToken: "tok", expiresIn: 3600 })
          : reply(status, {}),
      ),
    );
  }

  it("treats a refused credential as a token error", async () => {
    statuses(401);
    expect(await adapter().verify("identity", query("nin"))).toEqual({
      kind: "failed",
      reason: "token_error",
    });
  });

  it("treats rate limiting as retryable elsewhere", async () => {
    statuses(429);
    expect(await adapter().verify("identity", query("nin"))).toEqual({
      kind: "failed",
      reason: "http_429",
    });
  });

  it("treats a 5xx as the vendor being broken", async () => {
    statuses(503);
    expect(await adapter().verify("identity", query("nin"))).toEqual({
      kind: "failed",
      reason: "http_5xx",
    });
  });

  it("treats any other 4xx as a refusal of this input", async () => {
    statuses(400);
    expect(await adapter().verify("identity", query("nin"))).toEqual({
      kind: "failed",
      reason: "client_error",
    });
  });

  it("treats an aborted call as a timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/token")) return reply(200, { accessToken: "tok", expiresIn: 3600 });
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }),
    );

    expect(await adapter().verify("identity", query("nin"))).toEqual({
      kind: "failed",
      reason: "timeout",
    });
  });

  it("treats a thrown socket error as a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/token")) return reply(200, { accessToken: "tok", expiresIn: 3600 });
        throw new Error("ECONNREFUSED");
      }),
    );

    expect(await adapter().verify("identity", query("nin"))).toEqual({
      kind: "failed",
      reason: "network",
    });
  });
});

describe("accepted identification types", () => {
  it("are NIN, driver's licence, passport and voter's card", () => {
    expect([...ONBOARDING_IDENTIFICATION_TYPES]).toEqual(["nin", "drivers_licence", "passport", "voters_card"]);
    for (const type of ONBOARDING_IDENTIFICATION_TYPES) {
      expect(validateIdentificationType(type)).toBe(type);
    }
  });

  it("refuses a type that isn't a Nigerian ID card", () => {
    expect(() => validateIdentificationType("student_id")).toThrow();
  });
});

describe("QoreID call budget", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shares one timeout between the token and the check", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        if (url.endsWith("/token")) {
          // Abort fires, promise resolves late.
          await new Promise((resolve) => setTimeout(resolve, 30));
          return reply(200, { accessToken: "tok", expiresIn: 3_600 });
        }
        return reply(200, { nin: { firstname: "Ada", lastname: "Obi" } });
      }),
    );

    // Separate 10s budgets would take 20s and blow the gateway's 30s read timeout.
    const outcome = await adapter({
      kyb: configured.kyb,
      kyc: { providerTimeoutMs: 5 },
    }).verify("identity", query("nin"));

    expect(outcome).toEqual({ kind: "failed", reason: "timeout" });
    expect(calls.filter((url) => !url.endsWith("/token"))).toEqual([]);
  });
});

describe("QoreID token cache", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fetches a new token after a lookup rejects the cached one", async () => {
    let tokenRequests = 0;
    let lookups = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/token")) {
          tokenRequests += 1;
          return reply(200, { accessToken: `tok-${tokenRequests}`, expiresIn: 3600 });
        }
        lookups += 1;
        return lookups === 1
          ? reply(401, {})
          : reply(200, { nin: { firstname: "Ada", lastname: "Obi" } });
      }),
    );
    const qoreid = adapter();

    const first = await qoreid.verify("identity", query("nin"));
    const second = await qoreid.verify("identity", query("nin"));

    expect(first).toMatchObject({ kind: "failed", reason: "token_error" });
    expect(second.kind).toBe("answered");
    expect(tokenRequests).toBe(2);
  });
});

describe("QoreID empty replies and tokens", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("sends an empty 2xx to a person instead of counting it as an outage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/token")
          ? reply(200, { accessToken: "tok", expiresIn: 3600 })
          : reply(200, undefined),
      ),
    );

    expect(await adapter().verify("identity", query("nin") as never)).toMatchObject({
      kind: "answered",
      result: { verdict: "unavailable", provider: "qoreid" },
    });
  });

  it("asks for one token when checks run in parallel", async () => {
    let tokenRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/token")) {
          tokenRequests += 1;
          return reply(200, { accessToken: "tok", expiresIn: 3600 });
        }
        return reply(200, { nin: { firstname: "Ada", lastname: "Obi" } });
      }),
    );
    const qoreid = adapter();

    await Promise.all([1, 2, 3].map(() => qoreid.verify("identity", query("nin") as never)));

    expect(tokenRequests).toBe(1);
  });
});

describe("QoreID TIN check", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  const tin = { taxIdentificationNumber: "12345678-0001", organizationName: "Bunch Dillon Ltd" };

  async function tinResult() {
    const outcome = await adapter().verify("tax_identification", tin);
    if (outcome.kind !== "answered") throw new Error(`expected an answer, got ${outcome.kind}`);
    return outcome.result;
  }

  it("is supported", () => {
    expect(adapter().supports("tax_identification", tin)).toBe(true);
  });

  it("asks the v2 TIN endpoint by GET and matches the taxpayer name", async () => {
    const calls = stubVendor({ "identities/tin/": { tin: { tin: "12345678-0001", taxpayerName: "BUNCH DILLON LIMITED" } } });

    const result = await tinResult();

    expect(calls[0]).toEqual({ url: "https://qoreid.test/v2/ng/identities/tin/12345678-0001", method: "GET", body: null });
    expect(result).toMatchObject({ check: "tax_identification", verdict: "match", provider: "qoreid" });
  });

  it("calls a different taxpayer a mismatch", async () => {
    stubVendor({ "identities/tin/": { tin: { taxpayerName: "Another Company Limited" } } });

    expect((await tinResult()).verdict).toBe("mismatch");
  });

  it("calls a reply without a taxpayer not found", async () => {
    stubVendor({ "identities/tin/": { tin: {} } });

    expect((await tinResult()).verdict).toBe("not_found");
  });
});
