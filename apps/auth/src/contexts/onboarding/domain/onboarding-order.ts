import type { OnboardingApplicantType } from './onboarding-application.repository';
import type { StoredM2mLicensePlan } from './m2m-license-plan.repository';
import { computeTotals, koboToNgn } from './quotation-totals';
import { cycleTerms, type BillingCycle } from './billing-cycle';

/** Per-device installation prices set in admin pricing; null until an admin sets one. */
export type InstallationFees = {
  enterpriseNgn: number | null;
  ownerOperatorNgn: number | null;
};

export function installationFeeFor(
  applicantType: OnboardingApplicantType,
  fees: InstallationFees,
): number | null {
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
  /** The one-time device purchase; absent on orders priced before devices were sold. */
  trackingDevicePerDeviceNgn?: number;
  trackingDevicesNgn?: number;
  /** Zero unless a new Telecom Master number was requested; absent on older paid orders. */
  telecomMasterSimNgn?: number;
  subtotalNgn: number;
  /** Absent on orders priced before discounts were reported. */
  discountNgn?: number;
  taxRateBp: number;
  taxNgn: number;
  totalNgn: number;
  /** What the same fleet costs to renew, shown before anyone commits. */
  renewalPerDeviceNgn: number;
};

/** Prices an application from the plan and the server-side billable quantity; the client sends a selection, never a total. */
export function buildOrderSummary(
  plan: StoredM2mLicensePlan,
  deviceCount: number,
  installationFeePerDeviceNgn: number,
  trackingDevicePerDeviceNgn: number,
  taxRateBp = 0,
  telecomMasterSimNgn = 0,
  billingCycle: BillingCycle = 'annual',
  chargePlan = true,
): OnboardingOrderSummary {
  const terms = cycleTerms(plan, billingCycle);
  if (!terms) throw new Error(`Plan ${plan.code} is not sold on the ${billingCycle} cycle`);
  const devicesNgn = chargePlan ? terms.firstPerDeviceNgn : 0;
  const installationNgn = installationFeePerDeviceNgn * deviceCount;
  const totals = computeTotals(
    [
      { quantity: 1, unitPriceKobo: toKobo(devicesNgn) },
      { quantity: deviceCount, unitPriceKobo: toKobo(trackingDevicePerDeviceNgn) },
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
    trackingDevicePerDeviceNgn,
    trackingDevicesNgn: trackingDevicePerDeviceNgn * deviceCount,
    telecomMasterSimNgn,
    subtotalNgn: koboToNgn(totals.subtotalKobo),
    discountNgn: koboToNgn(totals.discountKobo),
    taxRateBp,
    taxNgn: koboToNgn(totals.taxKobo),
    totalNgn: koboToNgn(totals.totalKobo),
    renewalPerDeviceNgn: terms.renewalPerDeviceNgn,
  };
}

/** What an order charges once per account, tax included: the plan and any Telecom Master SIM. */
export function accountChargeKobo(order: OnboardingOrderSummary | null): number {
  if (!order) return 0;
  // Orders paid before flat pricing charged the plan per device.
  const planNgn = order.devicesNgn === order.perDeviceNgn ? order.devicesNgn : 0;
  const net = toKobo(planNgn + (order.telecomMasterSimNgn ?? 0));
  return net + Math.round((net * order.taxRateBp) / 10_000);
}

export function toKobo(amountNgn: number): number {
  return Math.round(amountNgn * 100);
}
