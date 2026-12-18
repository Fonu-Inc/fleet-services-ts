import type {
  Device,
  DeviceLifecycleStatus,
  DeviceStatus,
  DeviceVerificationStatus,
} from "../entities/device.entity";

export type DeviceFilters = {
  tenantId: string;
  query?: string;
  manufacturer?: string;
  manufacturerIn?: string[];
  status?: DeviceStatus;
  lifecycleStatus?: DeviceLifecycleStatus;
  lifecycleStatusIn?: DeviceLifecycleStatus[];
  verificationStatus?: DeviceVerificationStatus;
  verifiedAfter?: Date;
  assigned?: boolean;
  vehicleId?: string;
  /** Only devices fitted to one of these vehicles; an empty list matches none. */
  vehicleIdIn?: readonly string[];
  /** With lastSeenIsNull also set, a device matching either is kept. */
  lastSeenAfter?: Date;
  lastSeenIsNull?: boolean;
};

export type HealthyStockQuery = {
  manufacturer?: string;
  model?: string;
  imeis?: readonly string[];
  limit?: number;
};

export interface DeviceRepository {
  save(device: Device): Promise<void>;
  /**
   * Moves a stock device only while it is still as `before` read it: held by the
   * same tenant, unfitted, with the same hold and in the same lifecycle state, so a
   * concurrent claim, suspension or hold is never overwritten. False when the
   * receiving tenant already holds the IMEI.
   */
  claimStockDevice(before: Device, moved: Device): Promise<boolean>;
  /** Runs `work` while holding a per-tenant lock shared by every pod, so two stock allocations for one tenant never count the same holdings. */
  withTenantAllocationLock<T>(tenantId: string, work: () => Promise<T>): Promise<T>;
  /** Sets or clears a stock-offer hold only while the device is still as `before` read it. */
  saveStockOfferHold(before: Device, after: Device): Promise<boolean>;
  /** Which of these IMEIs any device already holds, whatever tenant or lifecycle state. */
  findExistingImeis(imeis: string[]): Promise<Set<string>>;
  /**
   * Inserts new devices in one statement, falling back to one by one when a
   * concurrent insert collides on (tenant, IMEI). Returns how many were stored;
   * a collision is skipped, never an error.
   */
  insertMany(devices: Device[]): Promise<number>;
  /** Saves only while the stored device is still waiting, so one pod wins each verification outcome. */
  saveVerificationOutcome(device: Device, afterTimeout?: Device): Promise<boolean>;
  /** Advance telemetry only while the device is still in the reporting tenant. */
  saveTelemetry(device: Device): Promise<boolean>;
  findAll(filters: DeviceFilters): Promise<Device[]>;
  /** Healthy platform stock (isHealthyStock), oldest first; model halves match trimmed and case-blind. */
  findHealthyStock(options: HealthyStockQuery): Promise<Device[]>;
  countHealthyStock(options: Omit<HealthyStockQuery, "imeis" | "limit">): Promise<number>;
  /** `usable`: not held and still in service. `held`: everything not decommissioned. */
  countTenantDevices(tenantId: string): Promise<{ usable: number; held: number }>;
  /** One page of findAll in creation order, counted in the database. Ignores `query`. */
  findPage(filters: DeviceFilters, offset: number, limit: number): Promise<{ items: Device[]; total: number }>;
  findById(id: string, tenantId: string): Promise<Device | null>;
  /** One query for the exact (tenant, device) pairs given; a device held by another tenant is left out. */
  findScoped(scope: Array<{ tenantId: string; deviceId: string }>): Promise<Device[]>;
  /** The named devices this tenant holds; ids held elsewhere are left out. */
  findByIds(tenantId: string, ids: string[]): Promise<Device[]>;
  /**
   * A device by id alone, whatever tenant holds it. Only the platform calls
   * this: an administrator suspending a device does not know, and should not
   * have to supply, which tenant it belongs to.
   */
  findByIdAcrossTenants(id: string): Promise<Device | null>;
  /** Every device on the platform. Only platform-wide sweeps call this. */
  findAllAcrossTenants(): Promise<Device[]>;
  findByImei(imei: string, tenantId: string): Promise<Device | null>;
  /** Devices that still carry an IMEI, by id, across tenants. Only tracking's identity snapshot calls this. */
  listLiveAfter(afterId: string | null, limit: number): Promise<Device[]>;
  /** The live (not decommissioned) device holding this IMEI, whatever tenant. */
  findLiveByImei(imei: string): Promise<Device | null>;
  findByVehicleId(vehicleId: string, tenantId: string): Promise<Device | null>;
  deleteById(id: string, tenantId: string): Promise<void>;
  /**
   * Devices whose waiting window has closed, across every tenant. The sweep
   * that fails them runs platform-wide, so this deliberately takes no tenant.
   */
  findAwaitingVerificationPastDeadline(now: Date, limit: number): Promise<Device[]>;
  /**
   * Fitted, in-service trackers whose last contact falls in (after, upTo], across tenants but
   * the platform's own stock. Only the silent-tracker sweep calls this.
   */
  findFallenSilent(after: Date, upTo: Date, limit: number): Promise<Device[]>;
  /**
   * Devices awaiting initial Traccar registration or a retry that is due,
   * across every tenant. Decommissioned devices are left out.
   */
  findProvisionRetryDue(now: Date, limit: number): Promise<Device[]>;
  /** Updates only Traccar provisioning fields without overwriting ownership or telemetry. */
  saveProvisioning(before: Device, result: Device): Promise<boolean>;
  /**
   * Makes failed-provisioning devices due again with a fresh attempt budget, across tenants,
   * touching only the retry fields. `ids` null means all; decommissioned ones are left out.
   */
  requeueFailedProvisioning(ids: string[] | null, now: Date): Promise<number>;
}

export const DEVICE_REPOSITORY = Symbol("DEVICE_REPOSITORY");
