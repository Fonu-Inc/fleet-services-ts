import type { DeviceRequestStockInput } from "@shared/devices";
import type { StockReview } from "../ports/device-stock.port";
import type { DeviceSetupRequest, DeviceSetupRequestStatus } from "../entities/device-setup-request.entity";

export type DeviceSetupRequestFilters = {
  tenantId: string;
  status?: DeviceSetupRequestStatus;
  query?: string;
};

export interface DeviceSetupRequestRepository {
  reviewStock?(input: DeviceRequestStockInput): Promise<StockReview>;
  saveReviewed?(request: DeviceSetupRequest, input: DeviceRequestStockInput, fingerprint: string, waitForRemainder: boolean): Promise<void>;
  saveTransition?(request: DeviceSetupRequest, previousStatus: DeviceSetupRequestStatus): Promise<void>;
  save(request: DeviceSetupRequest): Promise<void>;
  /** Writes a platform status change only if the stored status is still `previousStatus`. */
  saveStatusChange(request: DeviceSetupRequest, previousStatus: DeviceSetupRequestStatus): Promise<boolean>;
  findAll(filters: DeviceSetupRequestFilters): Promise<DeviceSetupRequest[]>;
  findById(id: string, tenantId: string): Promise<DeviceSetupRequest | null>;
  /** Across every tenant: references are globally unique. */
  referenceExists(referenceNumber: string): Promise<boolean>;
  deleteById(id: string, tenantId: string): Promise<void>;
}

export const DEVICE_SETUP_REQUEST_REPOSITORY = Symbol("DEVICE_SETUP_REQUEST_REPOSITORY");
