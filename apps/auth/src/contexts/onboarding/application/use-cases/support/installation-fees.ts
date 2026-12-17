import { ConflictException } from '@nestjs/common';
import {
  BILLING_SETTING_KEYS,
  type BillingSettingsRepository,
  type StoredBillingSetting,
} from '@auth/onboarding/domain/billing-settings.repository';
import {
  installationFeeFor,
  type InstallationFees,
} from '@auth/onboarding/domain/onboarding-order';
import type { OnboardingApplicantType } from '@auth/onboarding/domain/onboarding-application.repository';

/** A price the platform admin hasn't set: nothing is charged on a made-up figure. */
export class PriceNotConfiguredError extends ConflictException {
  constructor(what: string) {
    super(`${what} hasn't been set in admin pricing yet, so this can't be charged. Contact support.`);
  }
}

export function requirePrice(value: number | null | undefined, what: string): number {
  if (value == null) throw new PriceNotConfiguredError(what);
  return value;
}

export function installationFeesFrom(
  stored: Record<string, StoredBillingSetting>,
): InstallationFees {
  return {
    enterpriseNgn: stored[BILLING_SETTING_KEYS.installationFeeEnterprise]?.value ?? null,
    ownerOperatorNgn: stored[BILLING_SETTING_KEYS.installationFeeOwnerOperator]?.value ?? null,
  };
}

export async function loadInstallationFees(
  settings: BillingSettingsRepository,
): Promise<InstallationFees> {
  return installationFeesFrom(await settings.getAll());
}

/** The admin-set installation price for this customer type; refuses when it isn't set. */
export function requiredInstallationFee(type: OnboardingApplicantType, fees: InstallationFees): number {
  return requirePrice(
    installationFeeFor(type, fees),
    type === 'owner_operator' ? 'The owner operator installation price' : 'The enterprise installation price',
  );
}

export function telecomMasterSimNgnFrom(
  stored: Record<string, StoredBillingSetting>,
): number | null {
  return stored[BILLING_SETTING_KEYS.telecomMasterSim]?.value ?? null;
}

export function trackingDeviceNgnFrom(
  stored: Record<string, StoredBillingSetting>,
): number | null {
  return stored[BILLING_SETTING_KEYS.trackingDevice]?.value ?? null;
}

/** The one-time price of each tracking device; refuses when it isn't set. */
export function requiredTrackingDevicePrice(stored: Record<string, StoredBillingSetting>): number {
  return requirePrice(trackingDeviceNgnFrom(stored), 'The tracking device price');
}

export async function loadTelecomMasterSimNgn(
  settings: BillingSettingsRepository,
): Promise<number | null> {
  return telecomMasterSimNgnFrom(await settings.getAll());
}
