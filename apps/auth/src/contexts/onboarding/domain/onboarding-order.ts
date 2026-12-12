import type { OnboardingApplicantType } from './onboarding-application.repository';
import type { StoredM2mLicensePlan } from './m2m-license-plan.repository';
import { computeTotals, koboToNgn } from './quotation-totals';
import { cycleTerms, type BillingCycle } from './billing-cycle';

/**
 * What installing one device costs when no price has been set.
 *
 * The live figure is a billing setting; this is only the starting value and
 * the fallback for an install that has not been seeded.
 */
export const DEFAULT_INSTALLATION_FEE_PER_DEVICE_NGN = 15_000;

/** One SIM for a new Telecom Master number, collected at the MTN service centre. */
export const DEFAULT_TELECOM_MASTER_SIM_NGN = 700;

export type InstallationFees = {
  enterpriseNgn: number;
  ownerOperatorNgn: number;
};

export function installationFeeFor(
  applicantType: OnboardingApplicantType,
  fees: InstallationFees,
): number {
  return applicantType === 'owner_operator'
    ? fees.ownerOperatorNgn
    : fees.enterpriseNgn;
}

export type OnboardingOrderSummary = {
  planCode: string;
  planName: string;
  billingCycle: BillingCycle;
  /** Days the first period lasts: 30 for monthly, the plan's validity for annual. */
  periodDays: number;
  deviceCount: number;
  /** Set when only part of the original request is payable in this order. */
  requestedDeviceCount?: number;
  /** Device models locked by this payment, in installation index order. */
  deviceLines?: { manufacturer: string; model: string; quantity: number; requestId?: string; modelId?: string; replacement?: boolean }[];
  perDeviceNgn: number;
  devicesNgn: number;
  installationNgn: number;
  installationPerDeviceNgn: number;
  /** Zero unless a new Telecom Master number was requested; absent on older paid orders. */
  telecomMasterSimNgn?: number;
  subtotalNgn: number;
  taxRateBp: number;
  taxNgn: number;
  totalNgn: number;
  /** What the same fleet costs to renew, shown before anyone commits. */
  renewalPerDeviceNgn: number;
};

/**
 * Prices an application using the billable device quantity provided by the server.
 *
 * The client sends a selection, never a total. Everything charged is computed
 * here from the plan and the billable quantity, so a tampered
 * request buys nothing.
 */
export function buildOrderSummary(
  plan: StoredM2mLicensePlan,
  deviceCount: number,
  installationFeePerDeviceNgn: number,
  taxRateBp = 0,
  telecomMasterSimNgn = 0,
  billingCycle: BillingCycle = 'annual',
): OnboardingOrderSummary {
  const terms = cycleTerms(plan, billingCycle);
  if (!terms) throw new Error(`Plan ${plan.code} is not sold monthly`);
  const devicesNgn = terms.firstPerDeviceNgn * deviceCount;
  const installationNgn = installationFeePerDeviceNgn * deviceCount;
  const totals = computeTotals(
    [
      { quantity: deviceCount, unitPriceKobo: toKobo(terms.firstPerDeviceNgn) },
      { quantity: deviceCount, unitPriceKobo: toKobo(installationFeePerDeviceNgn) },
      ...(telecomMasterSimNgn > 0
        ? [{ quantity: 1, unitPriceKobo: toKobo(telecomMasterSimNgn) }]
        : []),
    ],
    0,
    taxRateBp,
  );

  return {
    planCode: plan.code,
    planName: plan.name,
    billingCycle,
    periodDays: terms.validityDays,
    deviceCount,
    perDeviceNgn: terms.firstPerDeviceNgn,
    devicesNgn,
    installationNgn,
    installationPerDeviceNgn: installationFeePerDeviceNgn,
    telecomMasterSimNgn,
    subtotalNgn: koboToNgn(totals.subtotalKobo),
    taxRateBp,
    taxNgn: koboToNgn(totals.taxKobo),
    totalNgn: koboToNgn(totals.totalKobo),
    renewalPerDeviceNgn: terms.renewalPerDeviceNgn,
  };
}

export function toKobo(amountNgn: number): number {
  return Math.round(amountNgn * 100);
}
