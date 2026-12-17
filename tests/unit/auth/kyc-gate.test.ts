import { describe, expect, it } from "vitest";
import { FEATURE_CATALOG } from "@shared/access";
import type { FeatureFlagsService } from "../../../apps/auth/src/feature-flags.service";
import { KycGate, kycSwitchOf } from "../../../apps/auth/src/kyc-gate";

const gate = (on: string[]) =>
  new KycGate({ isOn: async (key: string) => on.includes(key) } as unknown as FeatureFlagsService);

describe("KycGate", () => {
  it("runs the checks while the audience's flag is on", async () => {
    expect(await gate(["kyc_device_partners"]).mode("device_partners")).toBe("checks");
  });

  it("passes everyone unchecked while the audience's flag is off", async () => {
    expect(await gate([]).mode("owner_operator")).toBe("pass");
  });

  it("hangs every audience flag off the main kyc flag", () => {
    for (const key of ["kyc_owner_operator", "kyc_enterprise", "kyc_device_partners"]) {
      expect(FEATURE_CATALOG.find((feature) => feature.key === key)?.requires).toEqual(["kyc"]);
    }
  });

  it("maps each mode to what a queued verification does", () => {
    expect([kycSwitchOf("checks"), kycSwitchOf("pass")]).toEqual(["run", "pass"]);
  });
});
