import { Inject, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { AppConfigService } from '@shared/config';
import { errorMessage, orFallback } from '@shared/errors';
import { type ServiceCaller, createServiceCaller } from '@shared/identity';

// Ids from requests go into URLs called with a cross-tenant admin token, so `../` must never pass.
// Validated as well as encoded: a value outside this shape is not an id we issued.
const SAFE_PATH_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Nest's unmatched-route message names fleet's internal URL; forwarding it would leak the topology.
const ROUTE_FALLBACK = /^Cannot (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) /i;

function isRouteFallback(raw: string | undefined): boolean {
  return !raw || ROUTE_FALLBACK.test(raw) || raw.includes('/fleet/internal');
}

function safeDownstreamMessage(raw: string | undefined, fallback: string): string {
  if (!raw || isRouteFallback(raw)) return fallback;
  return raw;
}

function isSafePathId(value: string): boolean {
  return SAFE_PATH_ID.test(value);
}

export type TenantExportTable = { columns: string[]; rows: Array<Array<string | number | boolean | null>> };

export type PlatformDeviceAction = 'suspend' | 'reinstate' | 'decommission' | 'update' | 'assign' | 'stock_import' | 'retry_provisioning';
export type TenantHoldCounts = { devices: number; vehicles: number; shareLinks: number };
export type TenantHoldResult = ({ ok: true } & TenantHoldCounts) | { ok: false; message: string };

const UNREACHABLE = { ok: false, status: 503, message: 'The device service could not be reached' } as const;

/** Facts auth needs from fleet. Fleet owns these records, so auth asks rather than reading fleet's tables. */
@Injectable()
export class FleetFactsService {
  private readonly logger = new Logger(FleetFactsService.name);

  private readonly caller: ServiceCaller;

  private readonly deviceLookups = new Map<string, Promise<Array<Record<string, unknown>> | null>>();

  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {
    this.caller = createServiceCaller(config, 'auth');
  }

  /** Active vehicles a tenant holds. Null when fleet is unreachable: callers must refuse to decide, not read it as zero. */
  async activeVehicleCount(tenantId: string): Promise<number | null> {
    const headers = this.caller.headers('fleet', { tenantId, legacyRole: 'OWNER_OPERATOR' });
    if (!headers) return null;

    return this.orWarn(`fleet_vehicle_count_failed:${tenantId}`, null, async () => {
      const response = await axios.get<{ data?: { activeVehicles?: number } }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/vehicle-count`,
        {
          headers,
          timeout: 3000,
          validateStatus: () => true,
        },
      );

      if (response.status !== 200) return null;
      const count = response.data?.data?.activeVehicles;
      return typeof count === 'number' ? count : null;
    });
  }

  /** Suspends, reinstates or decommissions a device; what that means is fleet's rule, so fleet applies it. */
  async actOnDevice(
    deviceId: string,
    action: PlatformDeviceAction,
    reason?: string | null,
  ): Promise<{ ok: true; device: Record<string, unknown> } | { ok: false; status: number; message: string }> {
    if (!isSafePathId(deviceId)) {
      return { ok: false, status: 404, message: 'Device not found' };
    }

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) {
      return { ok: false, status: 503, message: 'Device service is not configured' };
    }

    return this.orWarn(`fleet_device_${action}_failed:${deviceId}`, UNREACHABLE, async () => {
      const response = await axios.post<{ data?: Record<string, unknown>; message?: string }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/devices/${encodeURIComponent(deviceId)}/${encodeURIComponent(action)}`,
        action === 'suspend' ? { reason: reason ?? null } : {},
        {
          headers,
          timeout: 5000,
          validateStatus: () => true,
        },
      );

      if (response.status < 200 || response.status >= 300) {
        return this.deviceActionRefusal(deviceId, action, response.status, response.data?.message);
      }
      return { ok: true, device: response.data?.data ?? {} };
    });
  }

  /** Corrects the descriptive fields of a device, whatever tenant holds it. */
  async updateDevice(
    deviceId: string,
    patch: Record<string, unknown>,
  ): Promise<{ ok: true; device: Record<string, unknown> } | { ok: false; status: number; message: string }> {
    if (!isSafePathId(deviceId)) {
      return { ok: false, status: 404, message: 'Device not found' };
    }

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) {
      return { ok: false, status: 503, message: 'Device service is not configured' };
    }

    return this.orWarn(`fleet_device_update_failed:${deviceId}`, UNREACHABLE, async () => {
      const response = await axios.patch<{ data?: Record<string, unknown>; message?: string }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/devices/${encodeURIComponent(deviceId)}`,
        patch,
        { headers, timeout: 5000, validateStatus: () => true },
      );

      if (response.status < 200 || response.status >= 300) {
        return this.deviceActionRefusal(deviceId, 'update', response.status, response.data?.message);
      }
      return { ok: true, device: response.data?.data ?? {} };
    });
  }

  /** Moves stock devices to a tenant so they can be fitted from that tenant's fleet. */
  async assignDevicesToTenant(
    tenantId: string,
    deviceIds: string[],
    notes?: string,
  ): Promise<{ ok: true; updated: number } | { ok: false; status: number; message: string }> {
    if (!isSafePathId(tenantId) || deviceIds.some((id) => !isSafePathId(id))) {
      return { ok: false, status: 400, message: 'The tenant or device id is not valid' };
    }

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) {
      return { ok: false, status: 503, message: 'Device service is not configured' };
    }

    return this.orWarn(`fleet_device_assign_failed:${tenantId}`, UNREACHABLE, async () => {
      const response = await axios.post<{ data?: { updated?: number }; message?: string }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/devices/assign`,
        { tenantId, deviceIds, notes },
        { headers, timeout: 10000, validateStatus: () => true },
      );

      if (response.status < 200 || response.status >= 300) {
        return this.deviceActionRefusal(deviceIds[0] ?? tenantId, 'assign', response.status, response.data?.message);
      }
      return { ok: true, updated: response.data?.data?.updated ?? deviceIds.length };
    });
  }

  /** Re-queues failed tracker registrations; no ids means every failed device. */
  async requeueProvisioning(
    deviceIds?: string[],
  ): Promise<{ ok: true; requeued: number } | { ok: false; status: number; message: string }> {
    if (deviceIds?.some((id) => !isSafePathId(id))) {
      return { ok: false, status: 400, message: 'A device id is not valid' };
    }

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) {
      return { ok: false, status: 503, message: 'Device service is not configured' };
    }

    return this.orWarn('fleet_retry_provisioning_failed', UNREACHABLE, async () => {
      const response = await axios.post<{ data?: { requeued?: number }; message?: string }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/devices/retry-provisioning`,
        deviceIds?.length ? { deviceIds } : {},
        { headers, timeout: 30000, validateStatus: () => true },
      );

      if (response.status < 200 || response.status >= 300) {
        return this.deviceActionRefusal('retry-provisioning', 'retry_provisioning', response.status, response.data?.message);
      }
      return { ok: true, requeued: response.data?.data?.requeued ?? 0 };
    });
  }

  /** Returns the tenant's unfitted devices to platform stock; `remaining` counts units it still holds. */
  async returnDevicesToStock(tenantId: string): Promise<{ returned: number; remaining: number }> {
    if (!isSafePathId(tenantId)) throw new Error('The tenant id is not valid');
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) throw new Error('Device service is not configured');
    const response = await axios.post<{ data?: { returned?: number; remaining?: number }; message?: string }>(
      `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${tenantId}/devices/return-to-stock`,
      {},
      { headers, timeout: 30000, validateStatus: () => true },
    );
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Device service refused the return (${response.status}): ${response.data?.message ?? 'no message'}`);
    }
    return { returned: response.data?.data?.returned ?? 0, remaining: response.data?.data?.remaining ?? 0 };
  }

  /** Tops a tenant up to `target` devices from platform stock. Moves nothing the tenant already holds. */
  async allocateDevicesFromStock(
    tenantId: string,
    target: number,
    notes?: string,
  ): Promise<
    | { ok: true; deviceIds: string[]; held: number; shortfall: number }
    | { ok: false; status: number; message: string }
  > {
    if (!isSafePathId(tenantId) || !Number.isInteger(target) || target < 1) {
      return { ok: false, status: 400, message: 'The tenant or device count is not valid' };
    }

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) {
      return { ok: false, status: 503, message: 'Device service is not configured' };
    }

    return this.orWarn(`fleet_device_allocate_failed:${tenantId}`, UNREACHABLE, async () => {
      const response = await axios.post<{
        data?: { deviceIds?: string[]; held?: number; shortfall?: number };
        message?: string;
      }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/devices/allocate-from-stock`,
        { tenantId, target, notes },
        { headers, timeout: 30000, validateStatus: () => true },
      );

      if (response.status < 200 || response.status >= 300) {
        return this.deviceActionRefusal(tenantId, 'assign', response.status, response.data?.message);
      }
      const data = response.data?.data;
      return {
        ok: true,
        deviceIds: data?.deviceIds ?? [],
        held: data?.held ?? 0,
        shortfall: data?.shortfall ?? 0,
      };
    });
  }

  /** Registers devices the platform holds itself. A row's `line` in a rejection is its 1-based position in `rows`. */
  async importStockDevices(
    rows: Array<{ imei: string; manufacturer: string; model: string; name?: string }>,
  ): Promise<
    | {
        ok: true;
        created: number;
        skippedExisting: number;
        rejected: Array<{ line: number; imei: string; reason: string }>;
        rejectedTotal: number;
      }
    | { ok: false; status: number; message: string }
  > {
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) {
      return { ok: false, status: 503, message: 'Device service is not configured' };
    }

    return this.orWarn('fleet_stock_import_failed', UNREACHABLE, async () => {
      const response = await axios.post<{
        data?: {
          created?: number;
          skippedExisting?: number;
          rejected?: Array<{ line: number; imei: string; reason: string }>;
          rejectedTotal?: number;
        };
        message?: string;
      }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/devices/stock/import`,
        { rows },
        { headers, timeout: 120000, maxBodyLength: Infinity, validateStatus: () => true },
      );

      if (response.status < 200 || response.status >= 300) {
        return this.deviceActionRefusal('stock', 'stock_import', response.status, response.data?.message);
      }
      const data = response.data?.data;
      return {
        ok: true,
        created: data?.created ?? 0,
        skippedExisting: data?.skippedExisting ?? 0,
        rejected: data?.rejected ?? [],
        rejectedTotal: data?.rejectedTotal ?? 0,
      };
    });
  }

  /** A 404 naming no device is fleet missing the route: the device service is at fault, not the device. */
  private deviceActionRefusal(
    deviceId: string,
    action: PlatformDeviceAction,
    status: number,
    raw: string | undefined,
  ): { ok: false; status: number; message: string } {
    if (status === 404 && isRouteFallback(raw)) {
      this.logger.warn(`fleet_device_${action}_route_missing:${deviceId}`);
      return { ok: false, status: 503, message: 'The device service could not complete the change' };
    }
    return { ok: false, status, message: safeDownstreamMessage(raw, 'The device service refused the change') };
  }

  /** A tenant's vehicles, drivers or devices for the admin drawer. Null when fleet is unreachable, shown as unavailable, not empty. */
  async tenantResource(
    tenantId: string,
    resource: 'vehicles' | 'drivers' | 'devices',
  ): Promise<{ total: number; items: Array<Record<string, unknown>> } | null> {
    if (!isSafePathId(tenantId)) return null;

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    return this.orWarn(`fleet_tenant_${resource}_failed:${tenantId}`, null, async () => {
      const response = await axios.get<{
        data?: { total?: number; items?: Array<Record<string, unknown>> };
      }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/${encodeURIComponent(resource)}`,
        {
        headers,
        timeout: 4000,
        validateStatus: () => true,
      });

      if (response.status !== 200) return null;
      return {
        total: response.data?.data?.total ?? 0,
        items: response.data?.data?.items ?? [],
      };
    });
  }

  /** The plate for each vehicle id. Null when fleet is unreachable, so a screen shows no plate rather than a wrong one. */
  async vehicleLabels(tenantId: string, vehicleIds: string[]): Promise<Map<string, string> | null> {
    if (vehicleIds.length === 0) return new Map();
    if (!isSafePathId(tenantId)) return null;

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    const labels = new Map<string, string>();
    return this.orWarn(`fleet_vehicle_labels_failed:${tenantId}`, null, async () => {
      // Ids travel in the query string, so ask in chunks that stay well under a URL limit.
      for (let i = 0; i < vehicleIds.length; i += 100) {
        const response = await axios.get<{ data?: { labels?: Record<string, string> } }>(
          `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/vehicle-labels`,
          {
            headers,
            params: { ids: vehicleIds.slice(i, i + 100).join(',') },
            timeout: 4000,
            validateStatus: () => true,
          },
        );
        if (response.status !== 200) return null;
        for (const [id, label] of Object.entries(response.data?.data?.labels ?? {})) labels.set(id, label);
      }
      return labels;
    });
  }

  /** Every row of a tenant's vehicles, drivers or devices for the data export. Null when unreachable: the export must fail, not ship short. */
  async tenantExportTable(
    tenantId: string,
    scope: 'vehicles' | 'drivers' | 'devices',
  ): Promise<TenantExportTable | null> {
    if (!isSafePathId(tenantId)) return null;

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    return this.orWarn(`fleet_tenant_export_${scope}_failed:${tenantId}`, null, async () => {
      const response = await axios.get<{ data?: Partial<TenantExportTable> }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/export/${encodeURIComponent(scope)}`,
        { headers, timeout: 60000, validateStatus: () => true },
      );

      const data = response.data?.data;
      if (response.status !== 200 || !data?.columns || !data.rows) return null;
      return { columns: data.columns, rows: data.rows };
    });
  }

  /** The named devices this tenant holds; another tenant's are left out. Null when fleet is unreachable. */
  tenantDevicesByIds(tenantId: string, deviceIds: string[]): Promise<Array<Record<string, unknown>> | null> {
    const ids = deviceIds.filter(isSafePathId);
    if (!isSafePathId(tenantId)) return Promise.resolve(null);
    if (ids.length === 0) return Promise.resolve([]);

    // Identical calls already in flight share one request; nothing is kept once it settles.
    const key = `${tenantId}:${[...new Set(ids)].sort().join(',')}`;
    const pending = this.deviceLookups.get(key);
    if (pending) return pending;
    const call = this.fetchTenantDevices(tenantId, ids).finally(() => this.deviceLookups.delete(key));
    this.deviceLookups.set(key, call);
    return call;
  }

  private async fetchTenantDevices(tenantId: string, ids: string[]): Promise<Array<Record<string, unknown>> | null> {
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    return this.orWarn(`fleet_tenant_devices_by_ids_failed:${tenantId}`, null, async () => {
      const response = await axios.get<{ data?: { items?: Array<Record<string, unknown>> } }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/devices`,
        { headers, params: { ids: ids.join(',') }, timeout: 4000, validateStatus: () => true },
      );

      if (response.status !== 200) return null;
      return response.data?.data?.items ?? [];
    });
  }

  /** Ids of the tenant's devices on no vehicle, not on hold and still fittable. Null when fleet is unreachable. */
  async tenantUnfittedDeviceIds(tenantId: string): Promise<string[] | null> {
    if (!isSafePathId(tenantId)) return null;

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    return this.orWarn(`fleet_tenant_unfitted_devices_failed:${tenantId}`, null, async () => {
      const response = await axios.get<{ data?: { items?: Array<{ deviceId?: string }> } }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/devices`,
        { headers, params: { unfitted: 'true' }, timeout: 4000, validateStatus: () => true },
      );

      if (response.status !== 200) return null;
      return (response.data?.data?.items ?? []).flatMap((item) => (item.deviceId ? [item.deviceId] : []));
    });
  }

  /** Whether the tenant's named devices are reporting. Null when fleet could not be asked, which is not "all silent". */
  async tenantConnectivity(tenantId: string, deviceIds: string[]): Promise<{
    total: number;
    reporting: number;
    items: Array<Record<string, unknown>>;
  } | null> {
    if (!isSafePathId(tenantId)) return null;

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    return this.orWarn(`fleet_tenant_connectivity_failed:${tenantId}`, null, async () => {
      const response = await axios.get<{
        data?: {
          total?: number;
          reporting?: number;
          items?: Array<Record<string, unknown>>;
        };
      }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/connectivity`,
        {
          headers,
          params: { deviceIds: deviceIds.filter(isSafePathId).join(',') },
          timeout: 8000,
          validateStatus: () => true,
        },
      );

      if (response.status !== 200) return null;
      return {
        total: response.data?.data?.total ?? 0,
        reporting: response.data?.data?.reporting ?? 0,
        items: response.data?.data?.items ?? [],
      };
    });
  }

  /** A tracker's live state on Traccar and the command replies stored since `since`. Null when fleet could not be asked. */
  async traccarState(imei: string, since: Date | null): Promise<Record<string, unknown> | null> {
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;
    return this.orWarn(`fleet_traccar_state_failed:${imei}`, null, async () => {
      const response = await axios.get<{ data?: Record<string, unknown> }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/traccar/state`,
        { headers, params: { imei, ...(since ? { since: since.toISOString() } : {}) }, timeout: 15000, validateStatus: () => true },
      );
      return response.status === 200 ? response.data?.data ?? null : null;
    });
  }

  /** The tracker's recent reports from Traccar, oldest first. Null when fleet could not be asked. */
  async traccarTelemetry(imei: string, since: Date, limit: number): Promise<Record<string, unknown> | null> {
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;
    return this.orWarn(`fleet_traccar_telemetry_failed:${imei}`, null, async () => {
      const response = await axios.get<{ data?: Record<string, unknown> }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/traccar/telemetry`,
        { headers, params: { imei, since: since.toISOString(), limit }, timeout: 15000, validateStatus: () => true },
      );
      return response.status === 200 ? response.data?.data ?? null : null;
    });
  }

  /** Sends a command to the tracker over its GPRS session. Null when fleet could not be asked. */
  async traccarCommand(imei: string, command: string): Promise<Record<string, unknown> | null> {
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;
    return this.orWarn(`fleet_traccar_command_failed:${imei}`, null, async () => {
      const response = await axios.post<{ data?: Record<string, unknown> }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/traccar/commands`,
        { imei, command },
        { headers, timeout: 10000, validateStatus: () => true },
      );
      return response.status >= 200 && response.status < 300 ? response.data?.data ?? null : null;
    });
  }

  /** Opens verification on the tenant's named devices, skipping any already waiting or verified. Null when fleet could not be asked. */
  async beginDeviceVerification(
    tenantId: string,
    deviceIds: string[],
    reconcile = false,
  ): Promise<Array<Record<string, unknown>> | null> {
    const ids = deviceIds.filter(isSafePathId);
    if (!isSafePathId(tenantId)) return null;
    if (ids.length === 0) return [];

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    return this.orWarn(`fleet_begin_verification_failed:${tenantId}`, null, async () => {
      const response = await axios.post<{ data?: { items?: Array<Record<string, unknown>> } }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/devices/verification`,
        { deviceIds: ids, ...(reconcile ? { reconcile: true } : {}) },
        { headers, timeout: 15000, validateStatus: () => true },
      );

      if (response.status < 200 || response.status >= 300) return null;
      return response.data?.data?.items ?? [];
    });
  }

  /** Puts a fitted unit into the customer's fleet: the vehicle (once per registration) and the device on it. */
  async handOverInstalledUnit(
    tenantId: string,
    unit: { deviceId: string; vehicle: Record<string, unknown> },
  ): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
    if (!isSafePathId(tenantId) || !isSafePathId(unit.deviceId)) {
      return { ok: false, status: 404, message: 'Device not found' };
    }

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return { ok: false, status: 503, message: 'Device service is not configured' };

    return this.orWarn(`fleet_installed_unit_failed:${tenantId}`, UNREACHABLE, async () => {
      const response = await axios.post<{ message?: string }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/installed-units`,
        unit,
        { headers, timeout: 8000, validateStatus: () => true },
      );

      if (response.status >= 200 && response.status < 300) return { ok: true };
      return {
        ok: false,
        status: response.status,
        message: safeDownstreamMessage(response.data?.message, 'The device service refused the installed unit'),
      };
    });
  }

  /** Files vehicle papers that passed their check as the vehicle's compliance documents; a repeat changes nothing. */
  async fileVehiclePapers(
    tenantId: string,
    vehicleId: string,
    papers: { documentType: string; expiryDate: string }[],
  ): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
    if (!isSafePathId(tenantId) || !isSafePathId(vehicleId)) {
      return { ok: false, status: 404, message: 'Vehicle not found' };
    }

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return { ok: false, status: 503, message: 'Fleet service is not configured' };

    return this.orWarn(`fleet_vehicle_papers_failed:${tenantId}:${vehicleId}`, UNREACHABLE, async () => {
      const response = await axios.post<{ message?: string }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/vehicles/${encodeURIComponent(vehicleId)}/papers`,
        { papers },
        { headers, timeout: 8000, validateStatus: () => true },
      );
      if (response.status >= 200 && response.status < 300) return { ok: true };
      return {
        ok: false,
        status: response.status,
        message: safeDownstreamMessage(response.data?.message, 'The fleet service refused the vehicle papers'),
      };
    });
  }

  /** Platform status changes on a setup request; fleet owns the row. */
  async changeSetupRequest(
    tenantId: string,
    requestId: string,
    step: string,
    body: Record<string, unknown>,
  ): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
    if (!isSafePathId(requestId)) return { ok: false, status: 404, message: 'Device request not found' };
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return { ok: false, status: 503, message: 'Device service is not configured' };
    return this.orWarn(`fleet_setup_request_${step}_failed:${requestId}`, UNREACHABLE, async () => {
      const response = await axios.post<{ message?: string }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/device-setup-requests/${encodeURIComponent(requestId)}/${step}`,
        { ...body, tenantId },
        { headers, timeout: 8000, validateStatus: () => true },
      );
      if (response.status >= 200 && response.status < 300) return { ok: true };
      return { ok: false, status: response.status, message: safeDownstreamMessage(response.data?.message, 'The device service refused the change') };
    });
  }

  /** One record for a support ticket's context. Null when unreachable or missing; the ticket is raised anyway. */
  async contextSnapshot(
    tenantId: string,
    resource: 'device' | 'vehicle',
    recordId: string,
  ): Promise<Record<string, unknown> | null> {
    if (!isSafePathId(tenantId) || !isSafePathId(recordId)) return null;

    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    return this.orWarn(`fleet_context_snapshot_failed:${tenantId}:${resource}`, null, async () => {
      const response = await axios.get<{ data?: Record<string, unknown> }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/context/${encodeURIComponent(resource)}/${encodeURIComponent(recordId)}`,
        {
          headers,
          timeout: 4000,
          validateStatus: () => true,
        },
      );

      if (response.status !== 200) return null;
      return response.data?.data ?? null;
    });
  }

  /** Holds a tenant's devices, vehicles and share links without detaching anything. Counts are newly held only. */
  async suspendTenantAssets(
    tenantId: string,
    body: { cause: 'manual' | 'non_payment'; reason: string; actor: { id: string; name: string } },
  ): Promise<TenantHoldResult> {
    return this.tenantHold(tenantId, 'suspend', body);
  }

  async reinstateTenantAssets(tenantId: string, cause: 'manual' | 'non_payment'): Promise<TenantHoldResult> {
    return this.tenantHold(tenantId, 'reinstate', { cause });
  }

  private async tenantHold(
    tenantId: string,
    action: 'suspend' | 'reinstate',
    body: Record<string, unknown>,
  ): Promise<TenantHoldResult> {
    if (!isSafePathId(tenantId)) return { ok: false, message: 'Tenant not found' };
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return { ok: false, message: 'Device service is not configured' };

    return this.orWarn(`fleet_tenant_${action}_failed:${tenantId}`, { ok: false, message: 'The device service could not be reached' }, async () => {
      const response = await axios.post<{ data?: Partial<TenantHoldCounts>; message?: string }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/${encodeURIComponent(tenantId)}/${action}`,
        body,
        { headers, timeout: 60000, validateStatus: () => true },
      );
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          message: safeDownstreamMessage(response.data?.message, 'The device service refused the change'),
        };
      }
      const data = response.data?.data ?? {};
      return {
        ok: true,
        devices: Number(data.devices ?? 0),
        vehicles: Number(data.vehicles ?? 0),
        shareLinks: Number(data.shareLinks ?? 0),
      };
    });
  }

  /** What a suspension would hold, per tenant. Null when fleet could not be asked: unknown, not zero. */
  async previewTenantHold(tenantIds: string[]): Promise<Map<string, TenantHoldCounts> | null> {
    const ids = tenantIds.filter(isSafePathId);
    if (ids.length === 0) return new Map();
    const headers = this.caller.headers('fleet', { legacyRole: 'PLATFORM_ADMIN' });
    if (!headers) return null;

    return this.orWarn('fleet_suspension_preview_failed', null, async () => {
      const response = await axios.post<{
        data?: { items?: Array<{ tenantId: string } & Partial<TenantHoldCounts>> };
      }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/tenants/suspension-preview`,
        { tenantIds: ids },
        { headers, timeout: 15000, validateStatus: () => true },
      );
      if (response.status < 200 || response.status >= 300) return null;
      const items = response.data?.data?.items ?? [];
      return new Map(
        items.map((item) => [
          item.tenantId,
          {
            devices: Number(item.devices ?? 0),
            vehicles: Number(item.vehicles ?? 0),
            shareLinks: Number(item.shareLinks ?? 0),
          },
        ]),
      );
    });
  }

  /** Current names of a tenant's vehicles and drivers by id. Empty maps when fleet is unreachable: callers fall back to ids. */
  async recordLabels(
    tenantId: string,
    ids: { vehicleIds: string[]; driverIds: string[]; alertIds?: string[] },
  ): Promise<{ vehicles: Map<string, string>; drivers: Map<string, string>; alerts: Map<string, string> }> {
    const empty = { vehicles: new Map<string, string>(), drivers: new Map<string, string>(), alerts: new Map<string, string>() };
    const vehicleIds = ids.vehicleIds.filter(isSafePathId);
    const driverIds = ids.driverIds.filter(isSafePathId);
    const alertIds = (ids.alertIds ?? []).filter(isSafePathId);
    if (vehicleIds.length === 0 && driverIds.length === 0 && alertIds.length === 0) return empty;
    const headers = this.caller.headers('fleet', { tenantId, legacyRole: 'OWNER_OPERATOR' });
    if (!headers) return empty;

    return this.orWarn(`fleet_record_labels_failed:${tenantId}`, empty, async () => {
      const response = await axios.get<{ data?: { vehicles?: Record<string, string>; drivers?: Record<string, string>; alerts?: Record<string, string> } }>(
        `${this.config.auth.fleetServiceUrl}/fleet/internal/record-labels`,
        {
          headers,
          params: { vehicleIds: vehicleIds.join(','), driverIds: driverIds.join(','), alertIds: alertIds.join(',') },
          timeout: 3000,
          validateStatus: () => true,
        },
      );
      if (response.status !== 200) return empty;
      return {
        vehicles: new Map(Object.entries(response.data?.data?.vehicles ?? {})),
        drivers: new Map(Object.entries(response.data?.data?.drivers ?? {})),
        alerts: new Map(Object.entries(response.data?.data?.alerts ?? {})),
      };
    });
  }

  private orWarn<T, F>(label: string, fallback: F, work: () => Promise<T>): Promise<T | F> {
    return orFallback(work, fallback, (error) => this.logger.warn(`${label}:${errorMessage(error)}`));
  }
}
