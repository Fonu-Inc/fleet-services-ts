import { describe, expect, it } from "vitest";
import { maskIdentifier } from "@auth/kyc/domain/masking";

describe("Masking an identifier for a log or an audit row", () => {
  it("keeps only the last four characters", () => {
    expect(maskIdentifier("RC1234567")).toBe("*****4567");
    expect(maskIdentifier("12345678901")).toBe("*******8901");
  });

  it("covers a value short enough that its tail would be most of it", () => {
    expect(maskIdentifier("1234")).toBe("****");
    expect(maskIdentifier("RC1")).toBe("***");
  });

  it("returns nothing for a blank value rather than a run of stars", () => {
    expect(maskIdentifier("")).toBe("");
    expect(maskIdentifier("   ")).toBe("");
  });

  it("trims before masking", () => {
    expect(maskIdentifier("  RC1234567  ")).toBe("*****4567");
  });

  it("reveals no digit of a nine-character number but the last four", () => {
    const masked = maskIdentifier("987654321");
    expect(masked).toBe("*****4321");
    expect(masked).not.toContain("98765");
  });
});
