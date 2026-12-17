import { describe, expect, it, vi } from "vitest";
import type { KycResultListeners, KycStoredCheckResult, KycVerification } from "@auth/kyc";
import { OnboardingKycListener } from "@auth/onboarding/application/listeners/onboarding-kyc.listener";

const NOW = new Date("2026-12-11T10:00:00Z");

const verification = (state: KycVerification["state"]) =>
  ({ id: "v-1", subjectType: "onboarding_application", subjectId: "app-1", state, checks: ["identity"], contradiction: null }) as unknown as KycVerification;

const RESULTS: KycStoredCheckResult[] = [{
  id: "r-1", verificationId: "v-1", check: "identity", verdict: "match", provider: "qoreid",
  reference: "x", summary: "Answered.", failureReason: null, checkedAt: NOW,
}];

function harness(status: string) {
  const application = { id: "app-1", reference: "APP-1", status, applicantType: "owner_operator" };
  const approve = { executeAsSystem: vi.fn(async () => undefined) };
  const reject = { executeAsSystem: vi.fn(async () => undefined) };
  const replaceForApplication = vi.fn(async () => undefined);
  const transitionStatus = vi.fn(async () => true);
  const applications = { findById: vi.fn(async () => application), transitionStatus, save: vi.fn(async () => undefined) };
  const activity = { record: vi.fn(async () => undefined) };
  const listeners = { register: vi.fn() } as unknown as KycResultListeners;
  const listener = new OnboardingKycListener(
    applications as never, approve as never, reject as never, { replaceForApplication } as never, activity as never, listeners,
  );
  return { listener, approve, reject, replaceForApplication, transitionStatus };
}

describe("OnboardingKycListener and a person already reviewing", () => {
  it("does not approve an application a person has opened, but keeps the results as their evidence", async () => {
    const h = harness("under_review");

    await h.listener.onFinal(verification("passed"), RESULTS);

    expect(h.approve.executeAsSystem).not.toHaveBeenCalled();
    expect(h.replaceForApplication).toHaveBeenCalledTimes(1);
    expect(h.transitionStatus).not.toHaveBeenCalled();
  });

  it("does not reject an application a person has opened", async () => {
    const h = harness("under_review");

    await h.listener.onFinal(verification("failed"), RESULTS);

    expect(h.reject.executeAsSystem).not.toHaveBeenCalled();
    expect(h.replaceForApplication).toHaveBeenCalledTimes(1);
  });

  it("follows the applicant type's KYC flag for its checks", async () => {
    const h = harness("submitted");
    const modes: Record<string, string> = { owner_operator: "unavailable", enterprise: "checks" };
    Object.assign(h.listener, { kycGate: { mode: async (audience: string) => modes[audience] } });

    expect(await h.listener.switchFor(verification("queued"))).toBe("hold");
    modes.owner_operator = "pass";
    expect(await h.listener.switchFor(verification("queued"))).toBe("pass");
    modes.owner_operator = "checks";
    expect(await h.listener.switchFor(verification("queued"))).toBe("run");
  });

  it("still approves an application nobody has opened yet", async () => {
    const h = harness("submitted");

    await h.listener.onFinal(verification("passed"), RESULTS);

    expect(h.approve.executeAsSystem).toHaveBeenCalledWith("app-1");
  });
});
