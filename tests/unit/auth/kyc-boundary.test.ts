import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const KYC = resolve(__dirname, "../../../apps/auth/src/contexts/kyc");

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** A boundary, not a folder: a kyc-to-onboarding import would defeat the split. */
describe("kyc context boundary", () => {
  const files = sources(KYC);

  it("finds the context's sources", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("imports nothing from contexts/onboarding", () => {
    const offenders = files.filter((file) => {
      const source = readFileSync(file, "utf8");
      return (
        source.includes("@auth/onboarding") ||
        source.includes("contexts/onboarding") ||
        /from\s+['"][^'"]*onboarding/.test(source)
      );
    });

    expect(offenders).toEqual([]);
  });

  it("imports nothing from another context at all", () => {
    const offenders = files.filter((file) =>
      // Platform code is allowed; another business context is not.
      /from\s+['"]@auth\/(?!session|kyc)/.test(readFileSync(file, "utf8")),
    );

    expect(offenders).toEqual([]);
  });
});

describe("The document catalog has one owner", () => {
  it("onboarding reuses the kyc list instead of keeping a copy", async () => {
    const kyc = await import("@auth/kyc");
    const onboarding = await import(
      "@auth/onboarding/domain/onboarding-application.repository"
    );

    // Same array, not merely equal: extraction and validation cannot drift.
    expect(onboarding.ONBOARDING_DOCUMENT_TYPES).toBe(kyc.KYC_DOCUMENT_TYPES);
  });
});
