import { describe, expect, it } from "vitest";
import { decideAutomatically } from "@auth/onboarding/domain/automated-decision";
import type {
  KybCheckResult,
  KybVerdict,
  KybVerificationCheck,
} from "@auth/kyc";

function result(
  check: KybVerificationCheck,
  verdict: KybVerdict,
  summary = "",
): KybCheckResult {
  return {
    check,
    verdict,
    reference: "RC1234567",
    summary: summary || `${check} ${verdict}`,
    fields: [],
    provider: "test-registry",
    checkedAt: new Date(),
  };
}

const ENTERPRISE_PASS = [
  result("cac_registration", "match"),
  result("tax_identification", "match"),
  result("vehicle_registration", "match"),
];

describe("Automated decision", () => {
  it("approves an enterprise applicant whose required checks all matched", () => {
    expect(decideAutomatically("enterprise", ENTERPRISE_PASS).outcome).toBe(
      "approve",
    );
  });

  it("approves an owner operator on identity and vehicle alone", () => {
    const decision = decideAutomatically("owner_operator", [
      result("identity", "match"),
      result("vehicle_registration", "match"),
    ]);

    expect(decision.outcome).toBe("approve");
  });

  it("rejects when a registry contradicts the application", () => {
    const decision = decideAutomatically("enterprise", [
      ...ENTERPRISE_PASS.slice(1),
      result("cac_registration", "mismatch", "registered to another company"),
    ]);

    expect(decision.outcome).toBe("reject");
    expect(decision.reason).toContain("registered to another company");
  });

  it("rejects when the registry has no such record", () => {
    const decision = decideAutomatically("enterprise", [
      ...ENTERPRISE_PASS.slice(1),
      result("cac_registration", "not_found"),
    ]);

    expect(decision.outcome).toBe("reject");
  });

  it("sends an unanswered check to a human rather than approving it", () => {
    const decision = decideAutomatically("enterprise", [
      result("cac_registration", "match"),
      result("tax_identification", "unavailable"),
      result("vehicle_registration", "match"),
    ]);

    expect(decision.outcome).toBe("manual_review");
    expect(decision.reason).toContain("tax identification");
  });

  it("sends a missing required check to a human", () => {
    const decision = decideAutomatically("enterprise", [
      result("cac_registration", "match"),
      result("vehicle_registration", "match"),
    ]);

    expect(decision.outcome).toBe("manual_review");
    expect(decision.reason).toContain("tax identification");
  });

  it("never approves on no checks at all", () => {
    expect(decideAutomatically("enterprise", []).outcome).toBe(
      "manual_review",
    );
    expect(decideAutomatically("owner_operator", []).outcome).toBe(
      "manual_review",
    );
  });

  it("prefers a contradiction over an unanswered check", () => {
    const decision = decideAutomatically("enterprise", [
      result("cac_registration", "mismatch"),
      result("tax_identification", "unavailable"),
    ]);

    expect(decision.outcome).toBe("reject");
  });

  it("holds back an approval the documents disagree with", () => {
    const decision = decideAutomatically("enterprise", ENTERPRISE_PASS, [
      "rc_number reads RC7654321 on the document, not RC1234567",
    ]);

    // Held for a person, never rejected: OCR on Nigerian paperwork is not
    // accurate enough to end an application on.
    expect(decision.outcome).toBe("manual_review");
    expect(decision.reason).toContain("RC7654321");
  });

  it("ignores document disagreement when a registry already contradicted", () => {
    const decision = decideAutomatically(
      "enterprise",
      [...ENTERPRISE_PASS.slice(1), result("cac_registration", "mismatch")],
      ["rc_number reads something else"],
    );

    expect(decision.outcome).toBe("reject");
  });

  // A fleet has one vehicle check per licence; a reviewer needs the plate.
  it("names the plate whose registration was contradicted", () => {
    const decision = decideAutomatically("owner_operator", [
      result("identity", "match"),
      { ...result("vehicle_registration", "match"), reference: "LAG-111-AA" },
      { ...result("vehicle_registration", "not_found", "No vehicle is registered under this plate."), reference: "LAG-222-BB" },
    ]);

    expect(decision.outcome).toBe("reject");
    expect(decision.reason).toContain("vehicle registration (LAG-222-BB)");
    expect(decision.reason).not.toContain("LAG-111-AA");
  });

  it("keeps identification numbers out of the reason", () => {
    const decision = decideAutomatically("owner_operator", [
      { ...result("identity", "mismatch", "Name differs."), reference: "A10000001" },
      result("vehicle_registration", "match"),
    ]);

    expect(decision.reason).toContain("identity");
    expect(decision.reason).not.toContain("A10000001");
  });

  it("does not let an extra passing check stand in for a required one", () => {
    const decision = decideAutomatically("owner_operator", [
      result("identity", "match"),
      result("cac_registration", "match"),
    ]);

    expect(decision.outcome).toBe("manual_review");
    expect(decision.reason).toContain("vehicle registration");
  });
});
