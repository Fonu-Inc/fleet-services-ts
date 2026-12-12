import { describe, expect, it } from "vitest";
import {
  companyNameMatches,
  indemnityCompanyNameMessage,
  indemnityPartyName,
  indemnitySignerNameError,
  normalizeCompanyName,
} from "@auth/onboarding/domain/company-name-match";

describe("companyNameMatches", () => {
  it.each([
    ["urilogicc", "urilogicc"],
    ["ACME LOGISTICS LTD", "Acme Logistics Ltd"],
    ["  acme   logistics, ltd. ", "Acme Logistics Ltd"],
    ["Societe Generale", "Société Générale"],
    ["O'Neil & Sons", "ONeil  Sons"],
  ])("accepts %j for %j", (typed, company) => {
    expect(companyNameMatches(typed, company)).toBe(true);
  });

  it.each([
    ["urilogic", "urilogicc"],
    ["Acme Logistcs", "Acme Logistics"],
    ["Acme Logistics", "Acme Logistics Ltd"],
    ["Acme Logistics Limited", "Acme Logistics Ltd"],
    ["Logistics Acme", "Acme Logistics"],
    ["Beta Haulage", "Acme Logistics"],
    ["", "Acme Logistics"],
    ["...", "..."],
  ])("refuses %j for %j", (typed, company) => {
    expect(companyNameMatches(typed, company)).toBe(false);
  });

  it("drops case, accents, punctuation and extra spaces only", () => {
    expect(normalizeCompanyName("  Nigéria  Breweries, Plc. ")).toBe("nigeria breweries plc");
  });

  it("names the field and the exact company name in the refusal", () => {
    expect(indemnityCompanyNameMessage("urilogicc")).toBe(
      'Company name on the indemnity form must be "urilogicc", exactly as on your application',
    );
  });
});

describe("indemnity signer name by applicant type", () => {
  const ownerOperator = {
    applicantType: "owner_operator" as const,
    organizationName: "Victor Chukwunweike Akaaha",
    contactFullName: "Victor Chukwunweike Akaaha",
  };
  const enterprise = {
    applicantType: "enterprise" as const,
    organizationName: "Acme Logistics Ltd",
    contactFullName: "Adaeze Okonkwo",
  };

  it("takes an owner operator's full name word for word, ignoring case, accents and punctuation", () => {
    expect(indemnitySignerNameError(ownerOperator, "VICTOR chukwunweike  akaahá")).toBeNull();
  });

  it("refuses an owner operator's name in another order or short of a word", () => {
    const message = 'Full name on the indemnity form must be "Victor Chukwunweike Akaaha", exactly as on your application';
    expect(indemnitySignerNameError(ownerOperator, "Chukwunweike Victor Akaaha")).toBe(message);
    expect(indemnitySignerNameError(ownerOperator, "Victor Akaaha")).toBe(message);
  });

  it("keeps the company name rule for an enterprise", () => {
    expect(indemnitySignerNameError(enterprise, "acme logistics ltd")).toBeNull();
    expect(indemnitySignerNameError(enterprise, "Adaeze Okonkwo")).toBe(indemnityCompanyNameMessage("Acme Logistics Ltd"));
  });

  it("names the individual as the party for an owner operator and the company for an enterprise", () => {
    expect(indemnityPartyName({ ...ownerOperator, organizationName: "Old Org Name" })).toBe("Victor Chukwunweike Akaaha");
    expect(indemnityPartyName(enterprise)).toBe("Acme Logistics Ltd");
  });
});
