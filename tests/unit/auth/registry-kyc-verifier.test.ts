import { describe, expect, it } from "vitest";
import type { AppConfigService } from "@shared/config";
import type { KybCheckResult, KybVerdict, KybVerification } from "@auth/kyc";
import type { StoredKyc } from "@auth/device-partner/domain/kyc";
import { RegistryKycVerifier } from "@auth/device-partner/infrastructure/registry-kyc-verifier";

type Call = { method: string; query: Record<string, unknown>; context: unknown };

function registries(verdict: KybVerdict) {
  const calls: Call[] = [];
  const answer = (method: string, check: KybCheckResult["check"]) =>
    async (query: Record<string, unknown>, context: unknown): Promise<KybCheckResult> => {
      calls.push({ method, query, context });
      return { check, verdict, reference: "x", summary: "registry says Jane Roe", fields: [], provider: "qoreid", checkedAt: new Date() };
    };
  const stub = {
    verifyCacRegistration: answer("cac", "cac_registration"),
    verifyTaxIdentification: answer("tin", "tax_identification"),
    verifyIdentity: answer("identity", "identity"),
    verifyVehicleRegistration: answer("vehicle", "vehicle_registration"),
  } as unknown as KybVerification;
  return { stub, calls };
}

function record(subjectType: StoredKyc["subjectType"], fields: Record<string, unknown>): StoredKyc {
  return {
    subjectType, subjectId: "sub-1", status: "verifying", fields, documents: {},
    submittedAt: new Date(), verifiedAt: null, decisionReason: null, updatedAt: new Date(),
  };
}

const config = (devicePartnerChecksEnabled = true) => ({ kyc: { devicePartnerChecksEnabled } }) as AppConfigService;

const INSTALLER = { firstName: "John", middleName: "Ade", lastName: "Doe", idType: "international_passport", idNumber: "A1234567" };

describe("RegistryKycVerifier", () => {
  it("checks an installer's ID under their full name and maps the passport type", async () => {
    const { stub, calls } = registries("match");
    const verdict = await new RegistryKycVerifier(stub, config()).verify(record("installer", INSTALLER));

    expect(verdict).toEqual({ status: "verified", reason: null, checks: [{ check: "identity", label: "ID", verdict: "match" }] });
    expect(calls).toEqual([{
      method: "identity",
      query: { identificationType: "passport", identificationNumber: "A1234567", contactFullName: "John Ade Doe" },
      context: { subjectType: "installer", subjectId: "sub-1" },
    }]);
  });

  it("sends a voter's card to a person without calling a registry", async () => {
    const { stub, calls } = registries("match");
    const verdict = await new RegistryKycVerifier(stub, config()).verify(record("installer", { ...INSTALLER, idType: "voters_card" }));

    expect(verdict.status).toBe("manual_review");
    expect(calls).toEqual([]);
  });

  it("checks a partner's CAC and TIN and rejects a mismatch without quoting the registry", async () => {
    const { stub, calls } = registries("mismatch");
    const verdict = await new RegistryKycVerifier(stub, config()).verify(
      record("partner", { companyName: "Arne Ltd", cacNumber: "RC123456", tin: "12345678" }),
    );

    expect(calls.map((c) => c.method)).toEqual(["cac", "tin"]);
    expect(verdict.status).toBe("rejected");
    expect(verdict.reason).not.toContain("Jane Roe");
    expect(verdict.checks?.map((c) => [c.check, c.verdict])).toEqual([["cac_registration", "mismatch"], ["tax_identification", "mismatch"]]);
  });

  it("skips the TIN check when the partner gave none", async () => {
    const { stub, calls } = registries("match");
    await new RegistryKycVerifier(stub, config()).verify(record("partner", { companyName: "Arne Ltd", cacNumber: "RC123456", tin: null }));

    expect(calls.map((c) => c.method)).toEqual(["cac"]);
  });

  it("accepts the submission without a registry call when the checks are switched off", async () => {
    const { stub, calls } = registries("mismatch");
    const verdict = await new RegistryKycVerifier(stub, config(false)).verify(record("installer", INSTALLER));

    expect(verdict).toEqual({ status: "verified", reason: null });
    expect(calls).toEqual([]);
  });

  it("sends an unanswered check to a person", async () => {
    const { stub } = registries("unavailable");
    const verdict = await new RegistryKycVerifier(stub, config()).verify(record("installer", INSTALLER));

    expect(verdict.status).toBe("manual_review");
  });
});
