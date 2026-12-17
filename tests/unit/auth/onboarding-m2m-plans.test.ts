import { describe, expect, it } from "vitest";
import { cycleTerms } from "@auth/onboarding/domain/billing-cycle";
import { GetM2mLicensePlansUseCase } from "@auth/onboarding/application/use-cases/get-m2m-license-plans.use-case";
import { InMemoryBillingSettingsRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-billing-settings.repository";
import { InMemoryM2mLicensePlanRepository } from "@auth/onboarding/infrastructure/persistence/in-memory-m2m-license-plan.repository";
import { seedAdminPlans, seedAdminPrices } from "../../support/admin-pricing";

describe("onboarding plans list", () => {
  it("sends the tracking device price with the plans", async () => {
    const plans = new InMemoryM2mLicensePlanRepository();
    const settings = new InMemoryBillingSettingsRepository();
    await seedAdminPlans(plans);
    await seedAdminPrices(settings);

    const result = await new GetM2mLicensePlansUseCase(plans, settings).execute();

    expect(result.data).toMatchObject({ telecomMasterSimNgn: 700, trackingDeviceNgn: 40_000 });
    expect(result.data.plans.map((p) => p.code)).toEqual(["m2m_standard", "m2m_advance"]);
  });

  it("sends null while admin has not set the device price", async () => {
    const result = await new GetM2mLicensePlansUseCase(new InMemoryM2mLicensePlanRepository(), new InMemoryBillingSettingsRepository()).execute();
    expect(result.data.trackingDeviceNgn).toBeNull();
  });

  it("charges the annual price less the admin discount, first year and renewal", () => {
    const plan = { perDeviceYear1Ngn: 60_000, perDeviceRenewalNgn: 50_000, perDeviceMonthlyNgn: 6_000, validityDays: 365, monthlyValidityDays: 30, annualDiscountPercent: 12.5 };
    expect(cycleTerms(plan, "annual")).toMatchObject({ firstPerDeviceNgn: 52_500, renewalPerDeviceNgn: 43_750 });
    expect(cycleTerms(plan, "monthly")?.firstPerDeviceNgn).toBe(6_000);
    expect(cycleTerms({ ...plan, annualDiscountPercent: null }, "annual")?.firstPerDeviceNgn).toBe(60_000);
  });
});
