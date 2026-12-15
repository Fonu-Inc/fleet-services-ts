import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { Vehicle, isFleetFuelType, isVehiclePurchaseType } from "../../domain/entities/vehicle.entity";
import type {
  VehicleFilters,
  VehiclePage,
  VehicleRepository,
  VehicleStatusCounts,
} from "../../domain/repositories/vehicle.repository";
import {
  FleetFinancialConfigRecord,
  VehicleRecord,
  getFleetOrm,
} from "../../../shared/infrastructure/persistence/fleet-orm";
import { isFleetAssetStatus } from "../../../shared/domain/fleet-status";

// Id breaks ties between rows created in the same instant, so pages never overlap.
const LIST_ORDER = { createdAt: "asc", id: "asc" } as const;

const SEARCHED_COLUMNS = [
  "id", "plateNumber", "registrationNumber", "vin", "make", "model", "type",
  "gpsImei", "gpsDeviceId", "gpsManufacturer", "gpsProvider", "gpsModel", "gpsFirmwareVersion",
] as const;

/** The list filters as one database condition, so paging and counting see the same rows. */
function vehicleWhere(filters: VehicleFilters) {
  const query = filters.query?.trim();
  const pattern = query ? `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const year = {
    ...(filters.yearFrom ? { $gte: filters.yearFrom } : {}),
    ...(filters.yearTo ? { $lte: filters.yearTo } : {}),
  };
  return {
    tenantId: filters.tenantId,
    ...(filters.ownerOperatorId ? { ownerOperatorId: filters.ownerOperatorId } : {}),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.ids ? { id: { $in: [...filters.ids] } } : {}),
    ...(filters.assigned === undefined
      ? {}
      : filters.assigned
        ? { assignedDriverId: { $ne: null } }
        : { assignedDriverId: null }),
    ...(Object.keys(year).length > 0 ? { year } : {}),
    ...(pattern ? { $or: SEARCHED_COLUMNS.map((column) => ({ [column]: { $ilike: pattern } })) } : {}),
  };
}

@Injectable()
export class MikroVehicleRepository implements VehicleRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  async save(vehicle: Vehicle): Promise<void> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();

    await em.upsert(VehicleRecord, {
      id: vehicle.id,
      plateNumber: vehicle.plateNumber,
      registrationNumber: vehicle.registrationNumber,
      vin: vehicle.vin,
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year,
      type: vehicle.type,
      fuelType: vehicle.fuelType,
      capacity: vehicle.capacity,
      capacityUnit: vehicle.capacityUnit,
      engineNumber: vehicle.engineNumber,
      color: vehicle.color,
      engineCapacityCc: vehicle.engineCapacityCc,
      purchaseType: vehicle.purchaseType,
      tenantId: vehicle.tenantId,
      status: vehicle.status,
      assignedDriverId: vehicle.assignedDriverId,
      ownerOperatorId: vehicle.ownerOperatorId,
      gpsImei: vehicle.gpsDevice?.imei ?? null,
      gpsManufacturer: vehicle.gpsDevice?.manufacturer ?? null,
      gpsModel: vehicle.gpsDevice?.model ?? null,
      gpsFirmwareVersion: vehicle.gpsDevice?.firmwareVersion ?? null,
      // Mirror the old fields during the transition so legacy rows and ad hoc queries remain usable.
      gpsDeviceId: vehicle.gpsDevice?.imei ?? null,
      gpsProvider: vehicle.gpsDevice?.manufacturer ?? null,
      gpsSerialNumber: vehicle.gpsDevice?.imei ?? null,
      gpsInstalledAt: vehicle.gpsDevice?.installedAt
        ? new Date(vehicle.gpsDevice.installedAt)
        : null,
      updatedAt: new Date(),
    });
  }

  async requirePapers(ids: string[], tenantId: string): Promise<void> {
    if (ids.length === 0) return;
    const orm = await getFleetOrm(this.config.db);
    await orm.em.fork().getConnection().execute(
      "update fleet_vehicles set papers_required = true where tenant_id = ? and id in (?)",
      [tenantId, ids],
    );
  }

  async listIdsAndOwnersByTenant(tenantId: string): Promise<Array<{ id: string; ownerOperatorId: string | null }>> {
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(VehicleRecord, { tenantId }, { fields: ["id", "ownerOperatorId"] });
    return records.map((record) => ({ id: String(record.id), ownerOperatorId: record.ownerOperatorId ?? null }));
  }

  async countActiveByTenant(tenantId: string): Promise<number> {
    const orm = await getFleetOrm(this.config.db);
    // toDomain reads an unrecognised status as active, so it counts here too.
    return orm.em.fork().count(VehicleRecord, {
      tenantId,
      status: { $nin: ["inactive", "maintenance", "decommissioned"] },
    });
  }

  async findAll(filters: VehicleFilters): Promise<Vehicle[]> {
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(VehicleRecord, vehicleWhere(filters), { orderBy: LIST_ORDER });
    return records.map((record) => this.toDomain(record));
  }

  async countByStatus(tenantId: string, ownerOperatorId?: string): Promise<VehicleStatusCounts> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const scope = { tenantId, ...(ownerOperatorId ? { ownerOperatorId } : {}) };
    const [total, inactive, maintenance, decommissioned] = await Promise.all([
      em.count(VehicleRecord, scope),
      em.count(VehicleRecord, { ...scope, status: "inactive" }),
      em.count(VehicleRecord, { ...scope, status: "maintenance" }),
      em.count(VehicleRecord, { ...scope, status: "decommissioned" }),
    ]);
    return { total, active: total - inactive - maintenance - decommissioned, inactive, maintenance, decommissioned };
  }

  async findPage(filters: VehicleFilters, offset: number, limit: number): Promise<VehiclePage> {
    const orm = await getFleetOrm(this.config.db);
    const [records, total] = await orm.em.fork().findAndCount(VehicleRecord, vehicleWhere(filters), {
      orderBy: LIST_ORDER,
      offset,
      limit,
    });
    return { items: records.map((record) => this.toDomain(record)), total };
  }

  async findById(id: string, tenantId: string): Promise<Vehicle | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(VehicleRecord, { id, tenantId });
    return record ? this.toDomain(record) : null;
  }

  async findByIds(ids: string[], tenantId: string): Promise<Vehicle[]> {
    if (ids.length === 0) return [];
    const orm = await getFleetOrm(this.config.db);
    const records = await orm.em.fork().find(VehicleRecord, { tenantId, id: { $in: ids } });
    return records.map((record) => this.toDomain(record));
  }

  // The vehicle's cost settings and fleet membership go with it.
  async deleteById(id: string, tenantId: string): Promise<void> {
    const orm = await getFleetOrm(this.config.db);
    await orm.em.fork().transactional(async (tx) => {
      await tx.nativeDelete(FleetFinancialConfigRecord, { vehicleId: id, tenantId });
      await tx.getConnection().execute(
        `delete from fleet_group_vehicles where tenant_id = ? and vehicle_id = ?`,
        [tenantId, id],
        "run",
        tx.getTransactionContext(),
      );
      await tx.nativeDelete(VehicleRecord, { id, tenantId });
    });
  }

  async findByPlateNumber(plateNumber: string, tenantId: string): Promise<Vehicle | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const key = plateNumber.trim().toUpperCase();
    const record = await em.findOne(VehicleRecord, {
      tenantId: tenantId.trim(),
      $or: [{ plateNumber: key }, { registrationNumber: key }],
    });
    return record ? this.toDomain(record) : null;
  }

  async findByAssignedDriverId(driverId: string, tenantId: string): Promise<Vehicle | null> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const record = await em.findOne(VehicleRecord, {
      assignedDriverId: driverId,
      tenantId,
    });
    return record ? this.toDomain(record) : null;
  }

  async findAllByOwnerOperatorId(ownerOperatorId: string, tenantId: string): Promise<Vehicle[]> {
    const orm = await getFleetOrm(this.config.db);
    const em = orm.em.fork();
    const records = await em.find(VehicleRecord, {
      ownerOperatorId,
      tenantId,
    });
    return records.map((record) => this.toDomain(record));
  }

  private toDomain(record: VehicleRecord) {
    return Vehicle.create({
      id: record.id,
      plateNumber: record.plateNumber,
      registrationNumber: record.registrationNumber ?? undefined,
      vin: record.vin ?? null,
      make: record.make ?? null,
      model: record.model,
      year: record.year ?? null,
      type: record.type === null || record.type === undefined
        ? null
        : record.type === "truck" || record.type === "van" || record.type === "trailer"
          ? record.type
          : null,
      fuelType: isFleetFuelType(record.fuelType) ? record.fuelType : null,
      capacity: record.capacity ?? null,
      capacityUnit: (record.capacityUnit as never) ?? null,
      engineNumber: record.engineNumber ?? null,
      color: record.color ?? null,
      engineCapacityCc: record.engineCapacityCc ?? null,
      purchaseType: isVehiclePurchaseType(record.purchaseType) ? record.purchaseType : null,
      tenantId: record.tenantId,
      status: isFleetAssetStatus(record.status) ? record.status : "active",
      assignedDriverId: record.assignedDriverId ?? null,
      ownerOperatorId: record.ownerOperatorId ?? null,
      gpsDevice:
        (record.gpsImei ?? record.gpsDeviceId)
        && (record.gpsManufacturer ?? record.gpsProvider)
          ? {
              imei: record.gpsImei ?? record.gpsDeviceId ?? "",
              manufacturer: record.gpsManufacturer ?? record.gpsProvider ?? "",
              model: record.gpsModel ?? "Unknown",
              firmwareVersion: record.gpsFirmwareVersion ?? "Unknown",
              installedAt:
                record.gpsInstalledAt?.toISOString() ?? new Date().toISOString(),
            }
          : null,
      createdAt: record.createdAt?.toISOString(),
    });
  }
}
