import { describe, expect, it } from "vitest";
import {
  buildOrderSummary,
  DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN,
  toKobo,
} from "@auth/onboarding/domain/onboarding-order";
import type { StoredM2mLicensePlan } from "@auth/onboarding/domain/m2m-license-plan.repository";
import { cycleTerms, renewalLeadDaysFor, standingTerms } from "@auth/onboarding/domain/billing-cycle";

const ADVANCE: StoredM2mLicensePlan = {
  id: "m2m-license-plan-m2m_advance",
  code: "m2m_advance",
  name: "M2M Advance License",
  description: "",
  perDeviceYear1Ngn: 124_000,
  perDeviceRenewalNgn: 80_000,
  perDeviceMonthlyNgn: null,
  validityDays: 365,
  monthlyValidityDays: 30,
  components: null,
  lastPriceChangedAt: null,
  sortOrder: 2,
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("Order summary", () => {
  it("reproduces the order on the payment screen", () => {
    const summary = buildOrderSummary(ADVANCE, 4, DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN);

    expect(summary.devicesNgn).toBe(124_000);
    expect(summary.installationNgn).toBe(60_000);
    expect(summary.totalNgn).toBe(184_000);
  });

  it("charges installation per device, not per application", () => {
    const one = buildOrderSummary(ADVANCE, 1, DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN);
    const ten = buildOrderSummary(ADVANCE, 10, DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN);

    expect(one.installationNgn).toBe(DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN);
    expect(ten.installationNgn).toBe(DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN * 10);
  });

  it("carries the renewal price so it is known before committing", () => {
    expect(buildOrderSummary(ADVANCE, 2, DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN).renewalPerDeviceNgn).toBe(80_000);
  });

  it("converts to kobo without floating point drift", () => {
    expect(toKobo(556_000)).toBe(55_600_000);
    expect(toKobo(0.1 + 0.2)).toBe(30);
  });
});

describe("Billing cycle", () => {
  const MONTHLY = { ...ADVANCE, perDeviceMonthlyNgn: 12_000 };

  it("prices a monthly order once per account per month, for a 30-day period", () => {
    const summary = buildOrderSummary(MONTHLY, 4, DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN, 0, 0, "monthly");

    expect(summary).toMatchObject({ billingCycle: "monthly", periodDays: 30, perDeviceNgn: 12_000, devicesNgn: 12_000, renewalPerDeviceNgn: 12_000 });
  });

  it("keeps annual orders on the first-year price and the plan's validity", () => {
    expect(buildOrderSummary(MONTHLY, 1, 0)).toMatchObject({ billingCycle: "annual", periodDays: 365, perDeviceNgn: 124_000 });
  });

  it("refuses a monthly order on a plan with no monthly price", () => {
    expect(() => buildOrderSummary(ADVANCE, 1, 0, 0, 0, "monthly")).toThrow();
  });

  it("renews a monthly tenant annually once the plan stops selling monthly", () => {
    expect(standingTerms(ADVANCE, "monthly")).toMatchObject({ cycle: "annual", renewalPerDeviceNgn: 80_000, validityDays: 365 });
  });

  it("has no annual terms on a monthly-only plan, and renews an annual tenant monthly", () => {
    const monthlyOnly = { ...MONTHLY, perDeviceYear1Ngn: null, perDeviceRenewalNgn: null };

    expect(cycleTerms(monthlyOnly, "annual")).toBeNull();
    expect(() => buildOrderSummary(monthlyOnly, 1, 0)).toThrow();
    expect(standingTerms(monthlyOnly, "annual")).toMatchObject({ cycle: "monthly", renewalPerDeviceNgn: 12_000, validityDays: 30 });
  });

  it("caps the renewal lead for monthly periods only", () => {
    expect(renewalLeadDaysFor("monthly", 30)).toBe(7);
    expect(renewalLeadDaysFor("monthly", 3)).toBe(3);
    expect(renewalLeadDaysFor("annual", 30)).toBe(30);
  });
});
