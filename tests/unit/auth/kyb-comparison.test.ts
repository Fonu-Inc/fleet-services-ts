import { describe, expect, it } from "vitest";
import {
  compareExact,
  compareName,
  describeMismatch,
  readString,
  verdictFrom,
} from "@auth/kyc/infrastructure/kyb/kyb-http";

describe("Registry name comparison", () => {
  it("accepts the company suffix variations a registry holds", () => {
    for (const registryName of [
      "ARNE LOGISTICS LIMITED",
      "Arne Logistics Ltd.",
      "Arne Logistics Nigeria Limited",
      "arne  logistics",
    ]) {
      expect(
        compareName("Company name", "Arne Logistics Ltd", registryName).matched,
      ).toBe(true);
    }
  });

  it("rejects a different company", () => {
    expect(
      compareName("Company name", "Arne Logistics Ltd", "Bola Haulage Ltd")
        .matched,
    ).toBe(false);
  });

  it("treats a missing registry value as no match", () => {
    expect(compareName("Company name", "Arne Logistics Ltd", null).matched).toBe(
      false,
    );
  });

  it("ignores case", () => {
    expect(compareName("Company name", "Arne Logistics", "ARNE logistics").matched).toBe(true);
  });

  it("ignores punctuation and hyphens, which a certificate and a form spell differently", () => {
    expect(
      compareName("Company name", "Arne Logistics Nigeria", "ARNE-LOGISTICS NIG.").matched,
    ).toBe(true);
    expect(compareName("Company name", "St. Mary Haulage", "ST MARY HAULAGE").matched).toBe(true);
  });

  it("ignores repeated spaces", () => {
    expect(compareName("Company name", "Arne  Logistics", "Arne   Logistics").matched).toBe(true);
  });

  it("ignores a company suffix wherever the registry puts it", () => {
    for (const registryName of [
      "Arne Logistics Limited",
      "Limited Arne Logistics",
      "Arne Limited Logistics",
      "Arne Logistics Plc",
      "Arne Logistics Nigeria",
    ]) {
      expect(compareName("Company name", "Arne Logistics", registryName).matched).toBe(true);
    }
  });
});

/**
 * These differences are meant to fail.
 *
 * The applicant has to enter the name exactly as it appears on the ID: a name
 * that reads almost right is what a borrowed identity looks like, and a
 * registry answer that agrees with "almost" is not evidence of anything. A
 * reviewer sees the mismatch and the compared fields, and decides.
 */
describe("Name differences that must not be smoothed over", () => {
  it("fails on a different word order", () => {
    expect(compareName("Name", "Arne Logistics", "Logistics Arne").matched).toBe(false);
  });

  it("fails when the registry has a middle name the applicant did not type", () => {
    expect(compareName("Name", "Ada Obi", "Ada Grace Obi").matched).toBe(false);
  });

  it("fails when the applicant typed a middle name the registry does not hold", () => {
    expect(compareName("Name", "Ada Grace Obi", "Ada Obi").matched).toBe(false);
  });

  it("fails on an initial against a full name, in either direction", () => {
    expect(compareName("Name", "A Obi", "Ada Obi").matched).toBe(false);
    expect(compareName("Name", "Ada Obi", "A Obi").matched).toBe(false);
  });
});

describe("Registry identifier comparison", () => {
  it("ignores spacing and case but nothing else", () => {
    expect(compareExact("RC number", "RC1234567", "rc 1234567").matched).toBe(
      true,
    );
    expect(compareExact("RC number", "RC1234567", "RC1234568").matched).toBe(
      false,
    );
  });
});

describe("Verdict", () => {
  it("needs every compared field to agree", () => {
    const fields = [
      compareName("Company name", "Arne Logistics Ltd", "ARNE LOGISTICS LTD"),
      compareExact("RC number", "RC1234567", "RC1234567"),
    ];
    expect(verdictFrom(fields)).toBe("match");

    fields.push(compareExact("Chassis number", "ABC123", "XYZ999"));
    expect(verdictFrom(fields)).toBe("mismatch");
  });

  it("explains which field disagreed", () => {
    const summary = describeMismatch([
      compareName("Registered owner", "Jane Doe", "John Smith"),
    ]);

    expect(summary).toContain("Registered owner");
    expect(summary).toContain("John Smith");
  });
});

describe("Reading a vendor payload", () => {
  it("walks a path and trims the value", () => {
    expect(readString({ cac: { companyName: "  Arne  " } }, "cac", "companyName")).toBe(
      "Arne",
    );
  });

  it("returns null for anything missing, blank or the wrong shape", () => {
    expect(readString({ cac: {} }, "cac", "companyName")).toBeNull();
    expect(readString({ cac: { companyName: "   " } }, "cac", "companyName")).toBeNull();
    expect(readString(null, "cac")).toBeNull();
    expect(readString({ cac: [] }, "cac", "companyName")).toBeNull();
  });

  it("accepts a number the vendor sent unquoted", () => {
    expect(readString({ entity: { tin: 12345678 } }, "entity", "tin")).toBe(
      "12345678",
    );
  });
});
