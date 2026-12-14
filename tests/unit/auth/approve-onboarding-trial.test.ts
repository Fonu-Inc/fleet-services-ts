import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryOnboardingApplicationRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-onboarding-application.repository";
import { ApproveOnboardingApplicationUseCase } from "@auth/onboarding/application/use-cases/decide-onboarding-application.use-cases";
import type { StoredOnboardingApplication } from "@auth/onboarding/domain/onboarding-application.repository";
import { TrialDaysResolver } from "../../../apps/auth/src/trial-days.resolver";
import { InMemoryTenantTrialRepository } from "../../../apps/auth/src/in-memory-tenant-trial.repository";

const NOW = new Date("2026-10-02T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function submitted(): StoredOnboardingApplication {
  return {
    id: "app-1",
    reference: "APP-2026-AAAA",
    tokenHash: "hash",
    applicantType: "owner_operator",
    organizationName: "Arne logistics Ltd",
    businessEmail: "jane@arne.com",
    organizationPhone: "+2348000000000",
    contactFullName: "Jane Doe",
    contactRole: null,
    streetAddress: "Mazi Fedelis Street",
    city: "Abuja",
    state: "FCT",
    rcNumber: null,
    taxIdentificationNumber: null,
    identificationType: null,
    identificationNumber: null,
    m2mPlanCode: "m2m_standard",
    billingCycle: "annual",
    billingEmail: null,
    billingEmailVerifiedAt: null,
    emailVerifiedAt: NOW,
    phoneVerifiedAt: NOW,
    status: "submitted",
    stage: "application",
    submittedAt: NOW,
    reviewedBy: null,
    reviewedAt: null,
    decisionReason: null,
    tenantId: null,
    setupLinkStatus: null,
    setupLinkSentAt: null,
    setupLinkError: null,
    setupLinkAttempts: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("Approving a self-serve application starts the trial", () => {
  let applications: InMemoryOnboardingApplicationRepository;
  let trials: InMemoryTenantTrialRepository;
  let trialDays: number | null;
  let override: number | null;
  let entitlementDays: number | null;
  let ids: number;

  beforeEach(async () => {
    applications = new InMemoryOnboardingApplicationRepository();
    trials = new InMemoryTenantTrialRepository();
    trialDays = 14;
    override = null;
    entitlementDays = null;
    ids = 0;
    await applications.save(submitted());
  });

  const approve = (
    stock = { tracked: false, availableQuantity: 0 },
    allocated = 0,
    allocate = vi.fn(async (_application: StoredOnboardingApplication, _target: number) => undefined),
  ) =>
    new ApproveOnboardingApplicationUseCase(
      applications,
      {} as never,
      { findByEmail: async () => null } as never,
      {} as never,
      { save: async () => undefined } as never,
      { save: async () => undefined } as never,
      {} as never,
      { generate: () => `id-${++ids}` },
      { availability: async () => stock, checkoutQuantity: async () => allocated } as never,
      { findByTier: async () => ({ code: "starter-code", trialDays }) } as never,
      trials,
      new TrialDaysResolver(
        { get: async () => ({ onboardingTrialDaysOverride: override }) } as never,
        { findByPlanCode: async () => (entitlementDays === null ? null : { trialDays: entitlementDays }) } as never,
      ),
      { paymentOpened: async () => "sent" } as never,
      {} as never,
      { allocate } as never,
    );

  it("opens checkout for 3 of 5 requested units and keeps the original demand", async () => {
    await applications.saveDeviceRequest({
      id: "req-1", applicationId: "app-1", quantity: 5, confirmedAvailableQuantity: 3,
      useCase: "Fleet", notes: null, createdAt: NOW, updatedAt: NOW,
    });
    const allocate = vi.fn();
    const result = await approve({ tracked: true, availableQuantity: 4 }, 3, allocate).executeAsSystem("app-1");
    expect(allocate).toHaveBeenCalledWith(expect.objectContaining({ stage: "provisioning" }), 3);
    expect(result.data.stage).toBe("payment");
    expect(await applications.findDeviceRequestsByApplicationId("app-1")).toMatchObject([{ quantity: 5 }]);
  });

  it("keeps a zero-stock application out of checkout", async () => {
    await applications.saveDeviceRequest({
      id: "req-1", applicationId: "app-1", quantity: 5,
      useCase: "Fleet", notes: null, createdAt: NOW, updatedAt: NOW,
    });
    const allocate = vi.fn();
    const result = await approve({ tracked: true, availableQuantity: 0 }, 0, allocate).executeAsSystem("app-1");
    expect(allocate).toHaveBeenCalledWith(expect.objectContaining({ stage: "provisioning" }), 0);
    expect(result.data.stage).toBe("provisioning");
  });

  it("records a trial for the new tenant from the plan's trial days", async () => {
    const res = await approve().executeAsSystem("app-1");

    const trial = await trials.findByTenant(res.data.tenantId);
    expect(trial).not.toBeNull();
    expect(trial!.trialEndsAt.getTime() - trial!.startedAt.getTime()).toBe(14 * DAY_MS);
  });

  it("uses the override from the billing settings instead of the plan", async () => {
    override = 30;

    const res = await approve().executeAsSystem("app-1");

    const trial = await trials.findByTenant(res.data.tenantId);
    expect(trial!.trialEndsAt.getTime() - trial!.startedAt.getTime()).toBe(30 * DAY_MS);
  });

  it("prefers the plan's editable entitlements over its trial_days column", async () => {
    entitlementDays = 21;

    const res = await approve().executeAsSystem("app-1");

    const trial = await trials.findByTenant(res.data.tenantId);
    expect(trial!.trialEndsAt.getTime() - trial!.startedAt.getTime()).toBe(21 * DAY_MS);
  });

  it("lets the override beat the entitlements", async () => {
    entitlementDays = 21;
    override = 7;

    const res = await approve().executeAsSystem("app-1");

    const trial = await trials.findByTenant(res.data.tenantId);
    expect(trial!.trialEndsAt.getTime() - trial!.startedAt.getTime()).toBe(7 * DAY_MS);
  });

  it("records no trial when the plan has none", async () => {
    trialDays = 0;

    const res = await approve().executeAsSystem("app-1");

    expect(await trials.findByTenant(res.data.tenantId)).toBeNull();
  });
});
