import { describe, expect, it } from "vitest";
import {
  companyNameMatches,
  indemnityCompanyNameMessage,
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
