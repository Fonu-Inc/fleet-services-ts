import { describe, expect, it } from "vitest";
import type { FeatureFlagsService } from "../../../apps/auth/src/feature-flags.service";
import { KycGate, KycUnavailableError, kycSwitchOf } from "../../../apps/auth/src/kyc-gate";

const gate = (on: string[]) =>
  new KycGate({ isOn: async (key: string) => on.includes(key) } as unknown as FeatureFlagsService);

describe("KycGate", () => {
  it("runs the checks while the audience's flag is on", async () => {
    expect(await gate(["kyc_device_partners"]).mode("device_partners")).toBe("checks");
  });

  it("refuses while the flag is off and kyc_pass_when_off is off", async () => {
    const off = gate([]);
    expect(await off.mode("owner_operator")).toBe("unavailable");
    await expect(off.assertAvailable("owner_operator")).rejects.toBeInstanceOf(KycUnavailableError);
  });

  it("passes everyone unchecked while the flag is off and kyc_pass_when_off is on", async () => {
    expect(await gate(["kyc_pass_when_off"]).mode("enterprise")).toBe("pass");
  });

  it("maps each mode to what a queued verification does", () => {
    expect([kycSwitchOf("checks"), kycSwitchOf("pass"), kycSwitchOf("unavailable")]).toEqual(["run", "pass", "hold"]);
  });
});
