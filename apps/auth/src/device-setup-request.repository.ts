import {
  SETUP_REQUEST_APPROVED_STATUSES,
  SETUP_REQUEST_PENDING_STATUSES,
  type DeviceSetupRequestCharges,
  type DeviceSetupRequestStatus,
} from '@shared/devices';

export {
  SETUP_REQUEST_APPROVED_STATUSES,
  SETUP_REQUEST_PENDING_STATUSES,
  type DeviceSetupRequestStatus,
} from '@shared/devices';

/**
 * A device request as the platform approval queue reads it.
 *
 * This is the row the tenant wrote in the fleet service. The platform used to
 * keep its own copy in a second table, which nothing ever wrote to, so the
 * queue showed an empty list while requests piled up elsewhere.
 */
export type StoredDeviceSetupRequest = {
  id: string;
  tenantId: string;
  organisationName: string | null;
  requestingEmail: string | null;
  referenceNumber: string;
  /** Null until the platform picks the hardware; the tenant no longer chooses it. */
  manufacturer: string | null;
  model: string | null;
  trackerType: string | null;
  quantity: number;
  simRequired: boolean;
  vehicleId: string | null;
  state: string | null;
  city: string | null;
  preferredInstallDate: Date | null;
  /** Where the tenant collects the devices; null on requests made before pickup was required. */
  pickupLocationId: string | null;
  pickupLocationName: string | null;
  useCase: string;
  notes: string | null;
  status: DeviceSetupRequestStatus;
  /** Whether the tenant's onboarding was approved. Null when they never applied. */
  kycStatus: 'verified' | 'pending' | 'rejected' | null;
  /** The installer fitting the devices. */
  assignedTo: string | null;
  /** Priced at approval, kobo; null before. */
  charges: DeviceSetupRequestCharges | null;
  stockManaged?: boolean;
  stockReview?: { mix: { manufacturer:string; model:string; quantity:number }[]; waitForRemainder:boolean } | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
  timeline: Array<{ status: string; at: string; note: string | null }>;
  createdAt: Date;
  updatedAt: Date;
};

export type DeviceSetupRequestFilters = {
  status?: string;
  tenantId?: string;
  search?: string;
  manufacturer?: string;
  assignedTo?: string;
  dateFrom?: string;
  dateTo?: string;
};

export type DeviceSetupRequestSummary = {
  pendingApproval: number;
  /** Approved, waiting on the platform to confirm payment. Also counted in approved. */
  awaitingPayment: number;
  approved: number;
  rejected: number;
  devicesRequested: number;
};

export interface DeviceSetupRequestRepository {
  findAll(filters?: DeviceSetupRequestFilters): Promise<StoredDeviceSetupRequest[]>;
  findById(id: string): Promise<StoredDeviceSetupRequest | null>;
  summary(): Promise<DeviceSetupRequestSummary>;
  /**
   * Records a platform decision. Narrower than a general save: the platform
   * owns the decision columns and the timeline entry, and nothing else on a
   * request the tenant submitted.
   */
  recordDecision(input: {
    id: string;
    status: DeviceSetupRequestStatus;
    decidedBy: string;
    reason: string | null;
    charges: DeviceSetupRequestCharges | null;
    timeline: Array<{ status: string; at: string; note: string | null }>;
  }): Promise<void>;
  assign(
    id: string,
    assignedTo: string,
    timeline: Array<{ status: string; at: string; note: string | null }>,
  ): Promise<void>;
  /** A plain step along the lifecycle, such as payment confirmed or installation completed. */
  advance(input: {
    id: string;
    status: DeviceSetupRequestStatus;
    timeline: Array<{ status: string; at: string; note: string | null }>;
  }): Promise<void>;
}

export const DEVICE_SETUP_REQUEST_REPOSITORY = Symbol('DEVICE_SETUP_REQUEST_REPOSITORY');

/** The approval queue counters over a set of requests, as repository.summary() counts the whole table. */
export function summarizeSetupRequests(requests: readonly StoredDeviceSetupRequest[]): DeviceSetupRequestSummary {
  return {
    pendingApproval: requests.filter((r) => SETUP_REQUEST_PENDING_STATUSES.includes(r.status)).length,
    awaitingPayment: requests.filter((r) => r.status === 'awaiting_payment').length,
    approved: requests.filter((r) => SETUP_REQUEST_APPROVED_STATUSES.includes(r.status)).length,
    rejected: requests.filter((r) => r.status === 'rejected').length,
    devicesRequested: requests.reduce((total, r) => total + r.quantity, 0),
  };
}

/** Every status change is recorded, so the detail drawer's timeline is complete. */
export function appendSetupRequestTimeline(
  request: StoredDeviceSetupRequest,
  status: DeviceSetupRequestStatus,
  note: string | null,
) {
  return [...request.timeline, { status, at: new Date().toISOString(), note }];
}
