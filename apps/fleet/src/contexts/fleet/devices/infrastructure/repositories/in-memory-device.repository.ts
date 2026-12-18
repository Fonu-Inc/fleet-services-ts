import { Injectable } from "@nestjs/common";
import { scopeKey } from "../../domain/ports/installer-device-scope.port";
import { Device } from "../../domain/entities/device.entity";
import type { DeviceFilters, DeviceRepository, HealthyStockQuery } from "../../domain/repositories/device.repository";
import { UNHEALTHY_LIFECYCLE, orderPlatformStock } from "../../domain/platform-stock";
import { SYSTEM_TENANT_ID } from "@shared/identity";

@Injectable()
export class InMemoryDeviceRepository implements DeviceRepository {
  private readonly data = new Map<string, Device>();

  async save(device: Device): Promise<void> {
    this.data.set(device.id, device);
  }

  async withTenantAllocationLock<T>(_tenantId: string, work: () => Promise<T>): Promise<T> {
    return work();
  }

  async claimStockDevice(before: Device, moved: Device): Promise<boolean> {
    const stored = this.data.get(before.id);
    if (
      !stored
      || stored.tenantId !== before.tenantId
      || stored.vehicleId
      || stored.holdCause !== before.holdCause
      || stored.lifecycleStatus !== before.lifecycleStatus
    ) {
      return false;
    }
    this.data.set(moved.id, stored.update({
      tenantId: moved.tenantId, lifecycleStatus: moved.lifecycleStatus, status: moved.status,
      assignedAt: moved.assignedAt, holdCause: moved.holdCause,
    }));
    return true;
  }

  async saveStockOfferHold(before: Device, after: Device): Promise<boolean> {
    const stored = this.data.get(before.id);
    if (
      !stored
      || stored.tenantId !== before.tenantId
      || stored.vehicleId !== before.vehicleId
      || stored.holdCause !== before.holdCause
      || stored.lifecycleStatus !== before.lifecycleStatus
    ) {
      return false;
    }
    this.data.set(before.id, stored.update({ holdCause: after.holdCause }));
    return true;
  }

  async findExistingImeis(imeis: string[]): Promise<Set<string>> {
    const wanted = new Set(imeis);
    return new Set(Array.from(this.data.values()).filter((device) => wanted.has(device.imei)).map((device) => device.imei));
  }

  async insertMany(devices: Device[]): Promise<number> {
    let stored = 0;
    for (const device of devices) {
      const taken = Array.from(this.data.values()).some(
        (held) => held.tenantId === device.tenantId && held.imei === device.imei,
      );
      if (taken) continue;
      this.data.set(device.id, device);
      stored += 1;
    }
    return stored;
  }

  async saveVerificationOutcome(device: Device, afterTimeout?: Device): Promise<boolean> {
    const stored = this.data.get(device.id);
    if (!stored || stored.tenantId !== device.tenantId) return false;
    if (afterTimeout) {
      if (stored.verificationStatus !== "failed" || stored.verificationError !== "timeout" ||
          stored.lifecycleStatus !== afterTimeout.lifecycleStatus || stored.updatedAt !== afterTimeout.updatedAt) return false;
    } else if (stored.verificationStatus !== "waiting") return false;
    const { status, lifecycleStatus, verificationStatus, verificationDeadline, verificationError,
      verifiedAt, lastSeen, reportedProtocol, updatedAt } = device.toPrimitives();
    this.data.set(device.id, Device.create({
      ...stored.toPrimitives(), status, lifecycleStatus, verificationStatus, verificationDeadline, verificationError, updatedAt,
      ...(verificationStatus === "verified" ? { verifiedAt, lastSeen, reportedProtocol } : {}),
    }));
    return true;
  }

  async saveTelemetry(device: Device): Promise<boolean> {
    const stored = this.data.get(device.id);
    if (!stored || stored.tenantId !== device.tenantId || stored.lifecycleStatus === "decommissioned" || !device.lastSeen
      || (stored.lastSeen && Date.parse(device.lastSeen) <= Date.parse(stored.lastSeen))) return false;
    this.data.set(device.id, stored.update({
      lastSeen: device.lastSeen,
      reportedProtocol: device.reportedProtocol,
      signalStrength: device.signalStrength,
      batteryLevel: device.batteryLevel,
    }));
    return true;
  }

  async findAll(filters: DeviceFilters): Promise<Device[]> {
    const query = filters?.query?.trim().toLowerCase();

    return Array.from(this.data.values()).filter((device) => {
      if (device.tenantId !== filters.tenantId) {
        return false;
      }
      if (filters?.manufacturer && device.manufacturer !== filters.manufacturer) {
        return false;
      }
      if (filters?.vehicleIdIn && !(device.vehicleId && filters.vehicleIdIn.includes(device.vehicleId))) {
        return false;
      }
      if (filters?.manufacturerIn?.length && !filters.manufacturerIn.includes(device.manufacturer)) {
        return false;
      }
      if (filters?.status && device.status !== filters.status) {
        return false;
      }
      if (filters?.lifecycleStatus && device.lifecycleStatus !== filters.lifecycleStatus) {
        return false;
      }
      if (
        filters?.lifecycleStatusIn
        && !filters.lifecycleStatusIn.includes(device.lifecycleStatus)
      ) {
        return false;
      }
      if (
        filters?.verificationStatus
        && device.verificationStatus !== filters.verificationStatus
      ) {
        return false;
      }
      if (filters?.verifiedAfter) {
        if (!device.verifiedAt) return false;
        if (Date.parse(device.verifiedAt) < filters.verifiedAfter.getTime()) return false;
      }
      if (filters?.lastSeenIsNull || filters?.lastSeenAfter) {
        const never = !device.lastSeen;
        const recent = !!device.lastSeen && !!filters.lastSeenAfter
          && Date.parse(device.lastSeen) >= filters.lastSeenAfter.getTime();
        if (!((filters.lastSeenIsNull && never) || recent)) return false;
      }
      if (filters?.vehicleId && device.vehicleId !== filters.vehicleId) {
        return false;
      }
      if (
        filters?.assigned !== undefined
        && (filters.assigned ? !device.vehicleId : Boolean(device.vehicleId))
      ) {
        return false;
      }
      if (!query) {
        return true;
      }

      return [
        device.id,
        device.imei,
        device.manufacturer,
        device.model,
        device.firmwareVersion,
        device.status,
        device.lifecycleStatus,
        device.vehicleId ?? "",
      ].some((value) => value.toLowerCase().includes(query));
    });
  }

  async findByIds(tenantId: string, ids: string[]): Promise<Device[]> {
    return [...new Set(ids)].flatMap((id) => {
      const device = this.data.get(id);
      return device && device.tenantId === tenantId ? [device] : [];
    });
  }

  async findScoped(scope: Array<{ tenantId: string; deviceId: string }>): Promise<Device[]> {
    const wanted = new Set(scope.map((entry) => scopeKey(entry.tenantId, entry.deviceId)));
    return [...this.data.values()].filter((device) => wanted.has(scopeKey(device.tenantId, device.id)));
  }

  async findById(id: string, tenantId: string): Promise<Device | null> {
    const device = this.data.get(id);
    if (!device || device.tenantId !== tenantId) return null;
    return device;
  }

  async findHealthyStock(options: HealthyStockQuery): Promise<Device[]> {
    const same = (a: string, b?: string) => !b || a.trim().toLowerCase() === b.trim().toLowerCase();
    const imeis = options.imeis && new Set(options.imeis);
    const stock = orderPlatformStock(Array.from(this.data.values()).filter((device) =>
      device.tenantId === SYSTEM_TENANT_ID
      && same(device.manufacturer, options.manufacturer)
      && same(device.model, options.model)
      && (!imeis || imeis.has(device.imei))));
    return options.limit === undefined ? stock : stock.slice(0, Math.max(0, options.limit));
  }

  async countHealthyStock(options: Omit<HealthyStockQuery, "imeis" | "limit">): Promise<number> {
    return (await this.findHealthyStock(options)).length;
  }

  async countTenantDevices(tenantId: string): Promise<{ usable: number; held: number }> {
    const devices = Array.from(this.data.values()).filter((device) => device.tenantId === tenantId);
    return {
      usable: devices.filter((device) => !device.holdCause && !UNHEALTHY_LIFECYCLE.includes(device.lifecycleStatus)).length,
      held: devices.filter((device) => device.lifecycleStatus !== "decommissioned").length,
    };
  }

  async findPage(filters: DeviceFilters, offset: number, limit: number): Promise<{ items: Device[]; total: number }> {
    const all = await this.findAll({ ...filters, query: undefined });
    return { items: all.slice(offset, offset + limit), total: all.length };
  }

  async findAllAcrossTenants(): Promise<Device[]> {
    return Array.from(this.data.values());
  }

  async findByIdAcrossTenants(id: string): Promise<Device | null> {
    return this.data.get(id) ?? null;
  }

  async listLiveAfter(afterId: string | null, limit: number): Promise<Device[]> {
    return Array.from(this.data.values())
      .filter((device) => device.lifecycleStatus !== "decommissioned" && device.imei !== "" && device.id > (afterId ?? ""))
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, limit);
  }

  async findLiveByImei(imei: string): Promise<Device | null> {
    const wanted = imei.trim();
    return (
      Array.from(this.data.values()).find(
        (device) => device.imei === wanted && device.lifecycleStatus !== "decommissioned",
      ) ?? null
    );
  }

  async findByImei(imei: string, tenantId: string): Promise<Device | null> {
    const normalizedImei = imei.trim();
    return (
      Array.from(this.data.values()).find(
        (device) => device.imei === normalizedImei && device.tenantId === tenantId.trim(),
      ) ?? null
    );
  }

  async findByVehicleId(vehicleId: string, tenantId: string): Promise<Device | null> {
    return (
      Array.from(this.data.values()).find(
        (device) => device.vehicleId === vehicleId && device.tenantId === tenantId,
      ) ?? null
    );
  }

  async findFallenSilent(after: Date, upTo: Date, limit: number): Promise<Device[]> {
    const exempt = ["suspended", "decommissioned"];
    return Array.from(this.data.values())
      .filter((device) => {
        const seen = Date.parse(device.lastSeen ?? "");
        return seen > after.getTime() && seen <= upTo.getTime() && Boolean(device.vehicleId)
          && device.tenantId !== SYSTEM_TENANT_ID && !exempt.includes(device.lifecycleStatus) && !exempt.includes(device.status);
      })
      .sort((left, right) => Date.parse(left.lastSeen ?? "") - Date.parse(right.lastSeen ?? ""))
      .slice(0, limit);
  }

  async findAwaitingVerificationPastDeadline(now: Date, limit: number): Promise<Device[]> {
    return Array.from(this.data.values())
      .filter((device) => device.hasVerificationExpired(now.toISOString()))
      .sort(
        (left, right) =>
          Date.parse(left.verificationDeadline ?? "")
          - Date.parse(right.verificationDeadline ?? ""),
      )
      .slice(0, limit);
  }

  async findProvisionRetryDue(now: Date, limit: number): Promise<Device[]> {
    return Array.from(this.data.values())
      .filter(
        (device) =>
          !device.traccarDeviceId && device.lifecycleStatus !== "decommissioned"
          && (device.provisionStatus === "pending" || (device.provisionStatus === "failed"
            && device.provisionNextAttemptAt !== null
            && Date.parse(device.provisionNextAttemptAt) <= now.getTime())),
      )
      .sort((a, b) => (a.provisionNextAttemptAt ?? "z").localeCompare(b.provisionNextAttemptAt ?? "z")
        || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, limit);
  }

  async saveProvisioning(before: Device, result: Device): Promise<boolean> {
    const stored = this.data.get(before.id);
    if (!stored || stored.imei !== before.imei || stored.traccarDeviceId || stored.lifecycleStatus === "decommissioned"
      || stored.provisionStatus !== before.provisionStatus || stored.provisionAttempts !== before.provisionAttempts
      || stored.provisionNextAttemptAt !== before.provisionNextAttemptAt) return false;
    this.data.set(stored.id, stored.withProvisioning({
      traccarDeviceId: result.traccarDeviceId, provisionStatus: result.provisionStatus,
      provisionAttempts: result.provisionAttempts, provisionNextAttemptAt: result.provisionNextAttemptAt,
      provisionError: result.provisionError,
    }));
    return true;
  }

  async requeueFailedProvisioning(ids: string[] | null, now: Date): Promise<number> {
    let requeued = 0;
    for (const device of this.data.values()) {
      if (device.provisionStatus !== "failed" || device.lifecycleStatus === "decommissioned") continue;
      if (ids && !ids.includes(device.id)) continue;
      this.data.set(
        device.id,
        device.withProvisioning({
          provisionStatus: "failed",
          provisionAttempts: 0,
          provisionNextAttemptAt: now.toISOString(),
          provisionError: null,
        }),
      );
      requeued++;
    }
    return requeued;
  }

  async deleteById(id: string, tenantId: string): Promise<void> {
    const device = this.data.get(id);
    if (!device || device.tenantId !== tenantId) return;
    this.data.delete(id);
  }
}
