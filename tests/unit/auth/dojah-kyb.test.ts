import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DojahKybAdapter } from "@auth/kyc/infrastructure/kyb/dojah-kyb.adapter";
import { QoreIdKybAdapter } from "@auth/kyc/infrastructure/kyb/qoreid-kyb.adapter";
import type { IdentityQuery, KycIdentificationType } from "@auth/kyc";

const configured = {
  kyb: {
    dojah: {
      baseUrl: "https://dojah.test",
      appId: "app-id",
      secretKey: "secret",
    },
  },
  kyc: { providerTimeoutMs: 10_000 },
};

type Call = { url: string; init: RequestInit };

function reply(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  };
}

function stubVendor(answer: unknown | null) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer === null ? reply(500, {}) : reply(200, answer);
    }),
  );
  return calls;
}

const adapter = (config: object = configured) =>
  Reflect.construct(DojahKybAdapter, [config]) as DojahKybAdapter;

async function answered(check: Parameters<DojahKybAdapter["verify"]>[0], query: unknown) {
  const outcome = await adapter().verify(check, query as never);
  if (outcome.kind !== "answered") {
    throw new Error(`expected an answer, got ${outcome.kind}`);
  }
  return outcome.result;
}

const tin = (taxIdentificationNumber = "12345678", organizationName = "Arne Logistics Ltd") => ({
  taxIdentificationNumber,
  organizationName,
});

const cac = (rcNumber = "RC1234567", organizationName = "Arne Logistics Ltd") => ({
  rcNumber,
  organizationName,
});

const identity = (identificationType: KycIdentificationType = "nin"): IdentityQuery => ({
  identificationType,
  identificationNumber: "12345678901",
  contactFullName: "Ada Obi",
});

describe("Dojah tax identification", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("asks the TIN lookup and matches the taxpayer name", async () => {
    const calls = stubVendor({
      entity: { taxpayer_name: "ARNE LOGISTICS LIMITED", tin: "12345678" },
    });

    const result = await answered("tax_identification", tin());

    expect(calls[0].url).toBe("https://dojah.test/api/v1/kyc/tin?tin=12345678");
    expect(result).toMatchObject({
      check: "tax_identification",
      verdict: "match",
      provider: "dojah",
    });
  });

  it("sends the secret key as-is, not as a bearer token", async () => {
    const calls = stubVendor({ entity: { taxpayer_name: "ARNE LOGISTICS", tin: "12345678" } });

    await answered("tax_identification", tin());

    expect(calls[0].init.headers).toMatchObject({
      AppId: "app-id",
      Authorization: "secret",
    });
  });

  it("contradicts a different taxpayer", async () => {
    stubVendor({ entity: { taxpayer_name: "BOLA HAULAGE LTD", tin: "12345678" } });

    const result = await answered("tax_identification", tin());

    expect(result.verdict).toBe("mismatch");
    expect(result.fields[0].matched).toBe(false);
  });

  it("reports not_found when no taxpayer is registered", async () => {
    stubVendor({ entity: {} });

    const result = await answered("tax_identification", tin());

    expect(result.verdict).toBe("not_found");
  });

  it("reports a failure rather than a verdict when the vendor does not answer", async () => {
    stubVendor(null);

    const outcome = await adapter().verify("tax_identification", tin());

    expect(outcome).toEqual({ kind: "failed", reason: "http_5xx" });
  });

  it("does not support a check it does not answer", async () => {
    const calls = stubVendor({});

    const outcome = await adapter().verify("vehicle_registration", {
      registrationNumber: "ABC-123",
      chassisNumber: null,
      expectedOwnerName: "Ada Obi",
    });

    expect(outcome).toEqual({ kind: "unsupported" });
    expect(calls).toHaveLength(0);
  });
});

describe("Dojah CAC fallback", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("derives the company type from the RC prefix", async () => {
    const calls = stubVendor({ entity: { company_name: "ARNE LOGISTICS LIMITED", rc_number: "RC1234567" } });

    const result = await answered("cac_registration", cac());

    expect(calls[0].url).toBe(
      "https://dojah.test/api/v1/kyc/cac/basic?rc_number=RC1234567&company_type=COMPANY",
    );
    expect(result.verdict).toBe("match");
  });

  it("maps a business name prefix to BUSINESS_NAME", async () => {
    const calls = stubVendor({ entity: { company_name: "ARNE LOGISTICS", rc_number: "BN1234567" } });

    await answered("cac_registration", cac("BN1234567", "Arne Logistics"));

    expect(calls[0].url).toContain("company_type=BUSINESS_NAME");
  });

  it("does not guess a company type for a number with no recognised prefix", async () => {
    const calls = stubVendor({});

    expect(adapter().supports("cac_registration", cac("1234567"))).toBe(false);
    expect(await adapter().verify("cac_registration", cac("1234567"))).toEqual({
      kind: "unsupported",
    });
    expect(calls).toHaveLength(0);
  });

  it("reports not_found when no company holds the number", async () => {
    stubVendor({ entity: {} });

    const result = await answered("cac_registration", cac());

    expect(result.verdict).toBe("not_found");
  });
});

describe("Dojah NIN fallback", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("asks the NIN lookup and matches the holder", async () => {
    const calls = stubVendor({
      entity: { first_name: "Ada", last_name: "Obi" },
    });

    const result = await answered("identity", identity());

    expect(calls[0].url).toBe("https://dojah.test/api/v1/kyc/nin?nin=12345678901");
    expect(result.verdict).toBe("match");
  });

  it("matches the full name as printed on the ID, middle name included", async () => {
    stubVendor({ entity: { first_name: "Ada", middle_name: "Grace", last_name: "Obi" } });

    const result = await answered("identity", { ...identity(), contactFullName: "Ada Grace Obi" });

    expect(result.verdict).toBe("match");
  });

  it("still fails when the registry has a middle name the applicant did not type", async () => {
    stubVendor({ entity: { first_name: "Ada", middle_name: "Grace", last_name: "Obi" } });

    const result = await answered("identity", { ...identity(), contactFullName: "Ada Obi" });

    expect(result.verdict).toBe("mismatch");
  });

  it("does not support a driver's licence, whose lookup needs a date of birth", async () => {
    const calls = stubVendor({});

    expect(adapter().supports("identity", identity("drivers_licence"))).toBe(false);
    expect(await adapter().verify("identity", identity("drivers_licence"))).toEqual({
      kind: "unsupported",
    });
    expect(calls).toHaveLength(0);
  });

  it("does not support a passport", async () => {
    expect(adapter().supports("identity", identity("passport"))).toBe(false);
  });
});

describe("Dojah registration", () => {
  it("registers nothing when its keys are unset", () => {
    const unconfigured = adapter({
      kyb: { dojah: { baseUrl: "https://dojah.test", appId: "", secretKey: "" } },
      kyc: { providerTimeoutMs: 10_000 },
    });

    expect(unconfigured.configured).toBe(false);
  });
});

describe("Verdict parity between providers", () => {
  afterEach(() => vi.unstubAllGlobals());

  // One record, two vendor shapes: the verdict must be identical.
  function stubBothVendors(person: {
    first: string;
    middle?: string;
    last: string;
  }) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/token")) {
          return reply(200, { accessToken: "token", expiresIn: 3_600 });
        }
        if (url.includes("dojah.test")) {
          return reply(200, {
            entity: {
              first_name: person.first,
              middle_name: person.middle,
              last_name: person.last,
            },
          });
        }
        return reply(200, {
          nin: {
            firstname: person.first,
            middlename: person.middle,
            lastname: person.last,
          },
        });
      }),
    );
  }

  const qoreid = () =>
    Reflect.construct(QoreIdKybAdapter, [
      {
        kyb: {
          qoreid: {
            baseUrl: "https://qoreid.test",
            clientId: "id",
            secret: "secret",
          },
        },
        kyc: { providerTimeoutMs: 10_000 },
      },
    ]) as QoreIdKybAdapter;

  async function verdicts(
    person: Parameters<typeof stubBothVendors>[0],
    applicant = "Ada Obi",
  ) {
    stubBothVendors(person);
    const query = { ...identity(), contactFullName: applicant } as never;
    const viaDojah = await adapter().verify("identity", query);
    const viaQoreid = await qoreid().verify("identity", query);
    if (viaDojah.kind !== "answered" || viaQoreid.kind !== "answered") {
      throw new Error("expected both providers to answer");
    }
    return [viaDojah.result.verdict, viaQoreid.result.verdict] as const;
  }

  it("gives the same verdict for a matching name, middle name included", async () => {
    expect(
      await verdicts({ first: "Ada", middle: "Grace", last: "Obi" }, "Ada Grace Obi"),
    ).toEqual(["match", "match"]);
  });

  it("gives the same verdict for a different first name", async () => {
    expect(
      await verdicts({ first: "Adaeze", middle: "Grace", last: "Obi" }, "Ada Grace Obi"),
    ).toEqual(["mismatch", "mismatch"]);
  });
});
