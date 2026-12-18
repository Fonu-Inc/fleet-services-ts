import { Inject, Injectable } from "@nestjs/common";
import { UniqueConstraintViolationException } from "@mikro-orm/core";
import { AppConfigService } from "@shared/config";
import {
  Device,
  isDeviceLifecycleStatus,
  isDeviceProvisionStatus,
  isDeviceProtocol,
  isDeviceStatus,
  isDeviceVerificationStatus,
} from "../../domain/entities/device.entity";
import { scopeKey } from "../../domain/ports/installer-device-scope.port";
import type { DeviceFilters, DeviceRepository, HealthyStockQuery } from "../../domain/repositories/device.repository";
import { UNHEALTHY_LIFECYCLE } from "../../domain/platform-stock";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { DeviceRecord, getFleetOrm } from "../../../shared/infrastructure/persistence/fleet-orm";

/** A suspended or retired tracker is expected to be silent. */
const SILENCE_EXEMPT = ["suspended", "decommissioned"];

@Injectable()
export class MikroDeviceRepository implements DeviceRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async save(device: Device): Promise<void> {
    const orm = await getFleetOrm(this.config.db);
    await orm.em.fork().upsert(DeviceRecord, toRecord(device));
  }

  async claimStockDevice(before: Device, moved: Device): Promise<boolean> {
    const orm = await getFleetOrm(this.config.db);
    const { id, tenantId, lifecycleStatus, status, assignedAt, updatedAt } = toRecord(moved);
    try {
      const updated = await orm.em.fork().nativeUpdate(
        DeviceRecord,
        { id, tenantId: before.tenantId, vehicleId: null, holdCause: before.holdCause, lifecycleStatus: before.lifecycleStatus },
        { tenantId, lifecycleStatus, status, assignedAt, updatedAt, holdCause: moved.holdCause, ...(moved.holdCause ? {} : { heldAt: null }) },
      );
      return updated > 0;
    } catch (error) {
      // The receiving tenant already holds this IMEI.
      if (error instanceof UniqueConstraintViolationException) return false;
      throw error;
    }
  }

  async withTenantAllocationLock<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    const orm = await getFleetOrm(this.config.db);
    return orm.em.fork().transactional(async (tx) => {
      await tx.execute("select pg_advisory_xact_lock(hashtext(?)::bigint)", [`device-allocation:${tenantId}`]);
      // The claims commit one by one on their own connections; the lock only has to outlive them.
      return work();
    });
  }

  async saveStockOfferHold(before: Device, after: Device): Promise<boolean> {
    const orm = await getFleetOrm(this.config.db);
    const updated = await orm.em.fork().nativeUpdate(
      DeviceRecord,
      { id: before.id, tenantId: before.tenantId, vehicleId: before.vehicleId, holdCause: before.holdCause, lifecycleStatus: before.lifecycleStatus },
      { holdCause: after.holdCause, heldAt: after.holdCause ? new Date() : null, updatedAt: new Date(after.updatedAt) },
    );
    return updated > 0;
  }

  async findExistingImeis(imeis: string[]): Promise<Set<string>> {
    if (imeis.length === 0) return new Set();
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(DeviceRecord, { imei: { $in: imeis } }, { fields: ["imei"] });
    return new Set(records.map((record) => record.imei));
  }

  async insertMany(devices: Device[]): Promise<number> {
    if (devices.length === 0) return 0;
    const orm = await getFleetOrm(this.config.db);
    const rows = devices.map((device) => toRecord(device));
    try {
      await orm.em.fork().insertMany(DeviceRecord, rows);
      return rows.length;
    } catch (error) {
      if (!(error instanceof UniqueConstraintViolationException)) throw error;
    }
    let stored = 0;
    for (const row of rows) {
      try {
        await orm.em.fork().insert(DeviceRecord, row);
        stored += 1;
      } catch (error) {
        if (!(error instanceof UniqueConstraintViolationException)) throw error;
      }
    }
    return stored;
  }

  async saveVerificationOutcome(device: Device, afterTimeout?: Device): Promise<boolean> {
    const orm = await getFleetOrm(this.config.db);
    const { id, tenantId, status, lifecycleStatus, verificationStatus, verificationDeadline,
      verificationError, verifiedAt, lastSeen, reportedProtocol, updatedAt } = toRecord(device);
    const expected = afterTimeout
      ? {
        verificationStatus: "failed",
        verificationError: "timeout",
        lifecycleStatus: afterTimeout.lifecycleStatus,
        updatedAt: new Date(afterTimeout.updatedAt),
      }
      : { verificationStatus: "waiting" };
    const updated = await orm.em.fork().nativeUpdate(DeviceRecord, { id, tenantId, ...expected }, {
      status, lifecycleStatus, verificationStatus, verificationDeadline, verificationError, updatedAt,
      ...(verificationStatus === "verified" ? { verifiedAt, lastSeen, reportedProtocol } : {}),
    });
    return updated > 0;
  }

  async saveTelemetry(device: Device): Promise<boolean> {
    const orm = await getFleetOrm(this.config.db);
    const { id, tenantId, lastSeen, reportedProtocol, signalStrength, batteryLevel } = toRecord(device);
    if (!lastSeen) return false;
    return (await orm.em.fork().nativeUpdate(DeviceRecord, {
      id, tenantId, lifecycleStatus: { $ne: "decommissioned" },
      $or: [{ lastSeen: null }, { lastSeen: { $lt: lastSeen } }],
    }, { lastSeen, reportedProtocol, signalStrength, batteryLevel })) > 0;
  }

  async findAll(filters: DeviceFilters): Promise<Device[]> {
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(DeviceRecord, deviceWhere(filters), { orderBy: { createdAt: "asc" } });

    const query = filters?.query?.trim().toLowerCase();
    const filtered = !query
      ? records
      : records.filter((record) =>
          [
            record.id,
            record.imei,
            record.name ?? "",
            record.manufacturer,
            record.model,
            record.firmwareVersion,
            record.status,
            record.lifecycleStatus,
            record.vehicleId ?? "",
          ].some((value) => value.toLowerCase().includes(query)),
        );

    return filtered.map((record) => this.toDomain(record));
  }

  async findHealthyStock(options: HealthyStockQuery): Promise<Device[]> {
    if (options.imeis?.length === 0 || (options.limit !== undefined && options.limit < 1)) return [];
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const { where, params } = healthyStockWhere(options);
    const rows = await em.getConnection().execute<Array<{ id: string }>>(
      `select id from fleet_devices where ${where} order by created_at, id${options.limit ? " limit ?" : ""}`,
      options.limit ? [...params, options.limit] : params,
    );
    if (rows.length === 0) return [];
    const rank = new Map(rows.map((row, index) => [row.id, index]));
    // Re-checked on hydration: a unit claimed in between must not be read as stock.
    const records = await em.find(DeviceRecord, {
      id: { $in: [...rank.keys()] },
      tenantId: SYSTEM_TENANT_ID,
      vehicleId: null,
      holdCause: null,
      lifecycleStatus: { $nin: [...UNHEALTHY_LIFECYCLE] },
    });
    return records.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!).map((record) => this.toDomain(record));
  }

  async countHealthyStock(options: Omit<HealthyStockQuery, "imeis" | "limit">): Promise<number> {
    const orm = await getFleetOrm(this.config.db);
    const { where, params } = healthyStockWhere(options);
    const [row] = await orm.em.getConnection().execute<Array<{ count: number }>>(
      `select count(*)::int as count from fleet_devices where ${where}`,
      params,
    );
    return row?.count ?? 0;
  }

  async countTenantDevices(tenantId: string): Promise<{ usable: number; held: number }> {
    const orm = await getFleetOrm(this.config.db);
    const [row] = await orm.em.getConnection().execute<Array<{ usable: number; held: number }>>(
      `select count(*) filter (where hold_cause is null and lifecycle_status not in (${UNHEALTHY_LIFECYCLE.map(() => "?").join(", ")}))::int as usable,
        count(*) filter (where lifecycle_status <> 'decommissioned')::int as held
       from fleet_devices where tenant_id = ?`,
      [...UNHEALTHY_LIFECYCLE, tenantId],
    );
    return { usable: row?.usable ?? 0, held: row?.held ?? 0 };
  }

  async findPage(filters: DeviceFilters, offset: number, limit: number): Promise<{ items: Device[]; total: number }> {
    const orm = await getFleetOrm(this.config.db);
    const [records, total] = await orm.em.fork().findAndCount(DeviceRecord, deviceWhere(filters), {
      orderBy: { createdAt: "asc", id: "asc" },
      offset,
      limit,
    });
    return { items: records.map((record) => this.toDomain(record)), total };
  }

  async findById(id: string, tenantId: string): Promise<Device | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(DeviceRecord, { id, tenantId });
    return record ? this.toDomain(record) : null;
  }

  async findByIds(tenantId: string, ids: string[]): Promise<Device[]> {
    if (ids.length === 0) return [];
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(DeviceRecord, { tenantId, id: { $in: ids } });
    return records.map((record) => this.toDomain(record));
  }

  async findScoped(scope: Array<{ tenantId: string; deviceId: string }>): Promise<Device[]> {
    if (scope.length === 0) return [];
    const wanted = new Set(scope.map((entry) => scopeKey(entry.tenantId, entry.deviceId)));
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(DeviceRecord, {
      tenantId: { $in: [...new Set(scope.map((entry) => entry.tenantId))] },
      id: { $in: [...new Set(scope.map((entry) => entry.deviceId))] },
    });
    return records.filter((record) => wanted.has(scopeKey(record.tenantId, record.id))).map((record) => this.toDomain(record));
  }

  async findAllAcrossTenants(): Promise<Device[]> {
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(DeviceRecord, {}, { orderBy: { createdAt: "asc" } });
    return records.map((record) => this.toDomain(record));
  }

  async findByIdAcrossTenants(id: string): Promise<Device | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(DeviceRecord, { id });
    return record ? this.toDomain(record) : null;
  }

  async findByImei(imei: string, tenantId: string): Promise<Device | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(DeviceRecord, {
      imei: imei.trim(),
      tenantId: tenantId.trim(),
    });
    return record ? this.toDomain(record) : null;
  }

  async listLiveAfter(afterId: string | null, limit: number): Promise<Device[]> {
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(
      DeviceRecord,
      { lifecycleStatus: { $ne: "decommissioned" }, imei: { $ne: "" }, id: { $gt: afterId ?? "" } },
      { orderBy: { id: "asc" }, limit },
    );
    return records.map((record) => this.toDomain(record));
  }

  async findLiveByImei(imei: string): Promise<Device | null> {
    const orm = await getFleetOrm(this.config.db);
    const record = await orm.em.fork().findOne(
      DeviceRecord,
      { imei: imei.trim(), lifecycleStatus: { $ne: "decommissioned" } },
      { orderBy: { createdAt: "asc" } },
    );
    return record ? this.toDomain(record) : null;
  }

  async findByVehicleId(vehicleId: string, tenantId: string): Promise<Device | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(DeviceRecord, { vehicleId, tenantId });
    return record ? this.toDomain(record) : null;
  }

  async findFallenSilent(after: Date, upTo: Date, limit: number): Promise<Device[]> {
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(
      DeviceRecord,
      {
        lastSeen: { $gt: after, $lte: upTo },
        vehicleId: { $ne: null },
        tenantId: { $ne: SYSTEM_TENANT_ID },
        lifecycleStatus: { $nin: SILENCE_EXEMPT },
        status: { $nin: SILENCE_EXEMPT },
      },
      { orderBy: { lastSeen: "asc" }, limit },
    );
    return records.map((record) => this.toDomain(record));
  }

  async findAwaitingVerificationPastDeadline(now: Date, limit: number): Promise<Device[]> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const records = await em.find(
      DeviceRecord,
      { verificationStatus: "waiting", verificationDeadline: { $lte: now } },
      { orderBy: { verificationDeadline: "asc" }, limit },
    );
    return records.map((record) => this.toDomain(record));
  }

  async findProvisionRetryDue(now: Date, limit: number): Promise<Device[]> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const records = await em.find(
      DeviceRecord,
      {
        traccarDeviceId: null,
        lifecycleStatus: { $ne: "decommissioned" },
        $or: [
          { provisionStatus: null },
          { provisionStatus: "pending" },
          { provisionStatus: "failed", provisionNextAttemptAt: { $lte: now } },
        ],
      },
      { orderBy: { provisionNextAttemptAt: "asc nulls last", createdAt: "asc", id: "asc" }, limit },
    );
    return records.map((record) => this.toDomain(record));
  }

  async saveProvisioning(before: Device, result: Device): Promise<boolean> {
    const orm = await getFleetOrm(this.config.db);
    const { traccarDeviceId, provisionStatus, provisionAttempts, provisionNextAttemptAt, provisionError } = toRecord(result);
    return (await orm.em.fork().nativeUpdate(
      DeviceRecord,
      {
        id: before.id, imei: before.imei, traccarDeviceId: null,
        lifecycleStatus: { $ne: "decommissioned" },
        $or: [{ provisionStatus: before.provisionStatus }, ...(before.provisionStatus === "pending" ? [{ provisionStatus: null }] : [])],
        provisionAttempts: before.provisionAttempts,
        provisionNextAttemptAt: before.provisionNextAttemptAt ? new Date(before.provisionNextAttemptAt) : null,
      },
      { traccarDeviceId, provisionStatus, provisionAttempts, provisionNextAttemptAt, provisionError },
    )) > 0;
  }

  async requeueFailedProvisioning(ids: string[] | null, now: Date): Promise<number> {
    const orm = await getFleetOrm(this.config.db);
    return orm.em.fork().nativeUpdate(
      DeviceRecord,
      {
        provisionStatus: "failed",
        lifecycleStatus: { $ne: "decommissioned" },
        ...(ids ? { id: { $in: ids } } : {}),
      },
      { provisionAttempts: 0, provisionNextAttemptAt: now, provisionError: null },
    );
  }

  async deleteById(id: string, tenantId: string): Promise<void> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    await em.nativeDelete(DeviceRecord, { id, tenantId });
  }

  private toDomain(record: DeviceRecord) {
    return Device.create({
      id: record.id,
      imei: record.imei,
      name: record.name ?? null,
      manufacturer: record.manufacturer,
      model: record.model,
      firmwareVersion: record.firmwareVersion,
      tenantId: record.tenantId,
      status: isDeviceStatus(record.status) ? record.status : "registered",
      lifecycleStatus: isDeviceLifecycleStatus(record.lifecycleStatus)
        ? record.lifecycleStatus
        : "registered",
      vehicleId: record.vehicleId ?? null,
      signalStrength: record.signalStrength ?? null,
      batteryLevel: record.batteryLevel ?? null,
      lastSeen: record.lastSeen?.toISOString() ?? null,
      assignedAt: record.assignedAt?.toISOString() ?? null,
      protocol:
        record.protocol && isDeviceProtocol(record.protocol) ? record.protocol : null,
      port: record.port ?? null,
      reportedProtocol: record.reportedProtocol ?? null,
      configuredAt: record.configuredAt?.toISOString() ?? null,
      verificationStatus:
        record.verificationStatus && isDeviceVerificationStatus(record.verificationStatus)
          ? record.verificationStatus
          : null,
      verificationDeadline: record.verificationDeadline?.toISOString() ?? null,
      verificationError: record.verificationError ?? null,
      verifiedAt: record.verifiedAt?.toISOString() ?? null,
      preSuspensionLifecycleStatus:
        record.preSuspensionLifecycleStatus
        && isDeviceLifecycleStatus(record.preSuspensionLifecycleStatus)
          ? record.preSuspensionLifecycleStatus
          : null,
      suspendedAt: record.suspendedAt?.toISOString() ?? null,
      suspensionReason: record.suspensionReason ?? null,
      suspendedBy: record.suspendedBy === "tenant" || record.suspendedBy === "platform" ? record.suspendedBy : null,
      holdCause: record.holdCause === "non_payment" || record.holdCause === "tenant_manual" || record.holdCause === "stock_offer"
        ? record.holdCause
        : null,
      traccarDeviceId: record.traccarDeviceId ?? null,
      provisionStatus:
        record.provisionStatus && isDeviceProvisionStatus(record.provisionStatus)
          ? record.provisionStatus
          : "pending",
      provisionAttempts: record.provisionAttempts ?? 0,
      provisionNextAttemptAt: record.provisionNextAttemptAt?.toISOString() ?? null,
      provisionError: record.provisionError ?? null,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    });
  }
}

function toRecord(device: Device) {
  return {
    id: device.id,
    imei: device.imei,
    name: device.name,
    manufacturer: device.manufacturer,
    model: device.model,
    firmwareVersion: device.firmwareVersion,
    tenantId: device.tenantId,
    status: device.status,
    lifecycleStatus: device.lifecycleStatus,
    vehicleId: device.vehicleId,
    signalStrength: device.signalStrength,
    batteryLevel: device.batteryLevel,
    lastSeen: device.lastSeen ? new Date(device.lastSeen) : null,
    assignedAt: device.assignedAt ? new Date(device.assignedAt) : null,
    protocol: device.protocol,
    port: device.port,
    reportedProtocol: device.reportedProtocol,
    configuredAt: device.configuredAt ? new Date(device.configuredAt) : null,
    verificationStatus: device.verificationStatus,
    verificationDeadline: device.verificationDeadline
      ? new Date(device.verificationDeadline)
      : null,
    verificationError: device.verificationError,
    verifiedAt: device.verifiedAt ? new Date(device.verifiedAt) : null,
    preSuspensionLifecycleStatus: device.preSuspensionLifecycleStatus,
    suspendedAt: device.suspendedAt ? new Date(device.suspendedAt) : null,
    suspensionReason: device.suspensionReason,
    suspendedBy: device.suspendedBy,
    traccarDeviceId: device.traccarDeviceId,
    provisionStatus: device.provisionStatus,
    provisionAttempts: device.provisionAttempts,
    provisionNextAttemptAt: device.provisionNextAttemptAt ? new Date(device.provisionNextAttemptAt) : null,
    provisionError: device.provisionError,
    createdAt: new Date(device.createdAt),
    updatedAt: new Date(device.updatedAt),
  };
}

function healthyStockWhere(options: HealthyStockQuery): { where: string; params: unknown[] } {
  const where = [
    "tenant_id = ?",
    "vehicle_id is null",
    "hold_cause is null",
    `lifecycle_status not in (${UNHEALTHY_LIFECYCLE.map(() => "?").join(", ")})`,
  ];
  const params: unknown[] = [SYSTEM_TENANT_ID, ...UNHEALTHY_LIFECYCLE];
  if (options.manufacturer) {
    where.push("lower(trim(manufacturer)) = ?");
    params.push(options.manufacturer.trim().toLowerCase());
  }
  if (options.model) {
    where.push("lower(trim(model)) = ?");
    params.push(options.model.trim().toLowerCase());
  }
  if (options.imeis) {
    where.push(`imei in (${options.imeis.map(() => "?").join(", ")})`);
    params.push(...options.imeis);
  }
  return { where: where.join(" and "), params };
}

function deviceWhere(filters: DeviceFilters) {
  return {
    tenantId: filters.tenantId,
    ...(filters?.manufacturer ? { manufacturer: filters.manufacturer } : {}),
    ...(filters?.manufacturerIn?.length ? { manufacturer: { $in: filters.manufacturerIn } } : {}),
    ...(filters?.status ? { status: filters.status } : {}),
    ...(filters?.lifecycleStatus ? { lifecycleStatus: filters.lifecycleStatus } : {}),
    ...(filters?.lifecycleStatusIn
      ? { lifecycleStatus: { $in: filters.lifecycleStatusIn } }
      : {}),
    ...(filters?.verificationStatus
      ? { verificationStatus: filters.verificationStatus }
      : {}),
    ...(filters?.verifiedAfter ? { verifiedAt: { $gte: filters.verifiedAfter } } : {}),
    ...(filters?.vehicleId ? { vehicleId: filters.vehicleId } : {}),
    ...(filters?.vehicleIdIn ? { $and: [{ vehicleId: { $in: [...filters.vehicleIdIn] } }] } : {}),
    ...(filters?.assigned === undefined
      ? {}
      : filters.assigned
        ? { vehicleId: { $ne: null } }
        : { vehicleId: null }),
    ...(filters?.lastSeenIsNull && filters?.lastSeenAfter
      ? { $or: [{ lastSeen: null }, { lastSeen: { $gte: filters.lastSeenAfter } }] }
      : filters?.lastSeenIsNull
        ? { lastSeen: null }
        : filters?.lastSeenAfter
          ? { lastSeen: { $gte: filters.lastSeenAfter } }
          : {}),
  };
}
