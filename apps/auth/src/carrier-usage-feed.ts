/** Data a carrier says one number has used on its current bundle. */
export type CarrierUsageReading = {
  mobileNumber: string;
  usedMb: number;
  observedAt: Date;
};

/**
 * One carrier's usage source. None is registered yet: no carrier API the
 * platform holds credentials for reports per-number bundle usage (see
 * docs/tech-debt.md), so the sync runs and records nothing until one is added.
 */
export interface CarrierUsageFeed {
  readonly carrierId: string;
  usage(mobileNumbers: string[]): Promise<CarrierUsageReading[]>;
}

export const CARRIER_USAGE_FEEDS = Symbol('CARRIER_USAGE_FEEDS');
