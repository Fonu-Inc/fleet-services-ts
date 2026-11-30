import type { DeviceRequestStockInput, reviewOnboardingStock } from "@shared/devices";

/** Requested stock against free platform units, with alternatives and a fingerprint to submit against. */
export type StockReview = ReturnType<typeof reviewOnboardingStock>;

export type StockReviewRecord = {
  requestId: string;
  tenantId: string;
  modelId: string;
  mix: unknown[];
  waitForRemainder: boolean;
};

/** Auth's device-stock context owns stock reviews and the waitlist. Throws when auth refuses or cannot be reached. */
export interface DeviceStockPort {
  /** Throws BadRequestException when the model is not a supported catalogue model. */
  reviewStock(input: DeviceRequestStockInput): Promise<StockReview>;
  recordReview(review: StockReviewRecord): Promise<void>;
  /** Whether stock offers manage this request, so the tenant may not move it. */
  isStockManaged(requestId: string, tenantId: string): Promise<boolean>;
}

export const DEVICE_STOCK_PORT = Symbol("DEVICE_STOCK_PORT");
