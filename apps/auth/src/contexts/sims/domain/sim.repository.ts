export const SIM_STATUSES = [
  'registered',
  'active',
  'assigned',
  'unassigned',
  'suspended',
  'deactivated',
] as const;

export const SIM_CARRIERS = ['MTN', 'Airtel', 'Glo', '9mobile'] as const;

export const SIM_PLANS = [
  'iot_basic',
  'iot_premium',
  'data_only',
  'data_sms',
  'data_sms_voice',
] as const;

export class DuplicateSimIccidError extends Error {
  constructor(iccid: string | null) {
    super(iccid ? `A SIM with ICCID ${iccid} already exists` : 'This SIM is already registered');
  }
}

export type SimCarrier = (typeof SIM_CARRIERS)[number];

export type StoredSim = {
  id: string;
  iccid: string | null;
  imsi: string | null;
  msisdn: string | null;
  carrier: string;
  plan: string;
  status: string;
  tenantId: string | null;
  deviceId: string | null;
  deviceName: string | null;
  deviceImei: string | null;
  deviceType: string | null;
  vehicleId: string | null;
  suspensionReason: string | null;
  suspensionCause?: string | null;
  preSuspensionStatus?: string | null;
  notes: string | null;
  dataUsageMb: number;
  dataLimitMb: number;
  smsUsage: number;
  smsLimit: number;
  monthlyCostNgn: number;
  activationDate: Date | null;
  expiryDate: Date | null;
  lastActivity: Date | null;
  signalStrength: number | null;
  networkType: string | null;
  roaming: boolean;
  /** When a usage reading last set dataUsageMb; null means usage was never reported. */
  usageReportedAt?: Date | null;
  fonuSimId: string | null;
  fonuStatus: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export const SIM_ASSIGNMENTS = ['tenant', 'no_tenant', 'device', 'no_device'] as const;
export type SimAssignment = (typeof SIM_ASSIGNMENTS)[number];

export type SimFilters = {
  status?: string;
  assignment?: SimAssignment;
  carrier?: string;
  tenantId?: string;
  search?: string;
  tenantIds?: string[];
  deviceIds?: string[];
  operators?: string[];
  page?: number;
  limit?: number;
  unpaged?: boolean;
};

export type TenantSimCount = { tenantId: string; activeSims: number };

export interface SimRepository {
  findAll(filters?: SimFilters): Promise<{ items: StoredSim[]; total: number }>;
  findById(id: string): Promise<StoredSim | null>;
  findByIccid(iccid: string): Promise<StoredSim | null>;
  findByIccids(iccids: string[]): Promise<StoredSim[]>;
  findByDeviceIds(deviceIds: string[]): Promise<StoredSim[]>;
  /** SIMs on a tenant's device, ordered by id, starting after `afterId`. */
  findLinkedPage(afterId: string | null, limit: number): Promise<StoredSim[]>;
  findByMsisdns(tenantId: string, msisdns: string[]): Promise<StoredSim[]>;
  save(sim: StoredSim): Promise<void>;
  delete(id: string): Promise<void>;
  countByStatus(): Promise<Record<string, number>>;
  countByCarrier(addedWithinDays?: number | null): Promise<Record<string, number>>;
  countUnassigned(): Promise<number>;
  countAssignment(): Promise<{ assignedToTenant: number; linkedToDevice: number }>;
  countActiveByTenant(): Promise<TenantSimCount[]>;
}

export const SIM_REPOSITORY = Symbol('SIM_REPOSITORY');
