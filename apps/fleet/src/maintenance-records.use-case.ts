import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "crypto";
import {
  isOverdueRecord,
  MAINTENANCE_RECORD_REPOSITORY,
  type CreateMaintenanceRecordInput,
  type MaintenanceRecordFilters,
  type MaintenanceRecordRepository,
  type MaintenanceRecordStatus,
  type StoredMaintenanceRecord,
} from "./maintenance-record.repository";
import { VEHICLE_REPOSITORY } from "./contexts/fleet/vehicles";
import type { VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { isVehicleAllowed, onlyAllowedVehicles, type AllowedVehicleIds } from "./allowed-vehicles";
import { knownVehicleId, resolveVehicleReference } from "./vehicle-reference";
import { toCsv } from "./utils/csv";
import { lagosToday } from "./utils/lagos-date";
import { exportAmount, exportDate, humanize } from "./utils/export-format";

export class MaintenanceRecordNotFoundError extends Error {}

type WithVehiclePlateNumber<T> = T & { vehiclePlateNumber: string | null; vehicleRegistrationNumber: string | null };

@Injectable()
export class MaintenanceRecordsUseCase {
  constructor(
    @Inject(MAINTENANCE_RECORD_REPOSITORY)
    private readonly repo: MaintenanceRecordRepository,
    @Inject(VEHICLE_REPOSITORY)
    private readonly vehicleRepo: VehicleRepository,
  ) {}

  private async withPlateNumber(rec: StoredMaintenanceRecord): Promise<WithVehiclePlateNumber<StoredMaintenanceRecord>> {
    const vehicle = await resolveVehicleReference(this.vehicleRepo, rec.vehicleId, rec.tenantId);
    const primitives = vehicle?.toPrimitives();
    return {
      ...rec,
      vehiclePlateNumber: primitives?.plateNumber ?? null,
      vehicleRegistrationNumber: primitives?.registrationNumber ?? primitives?.plateNumber ?? null,
    };
  }

  async list(tenantId: string, filters?: MaintenanceRecordFilters, allowed?: AllowedVehicleIds) {
    const { search, ...rest } = filters ?? {};
    const records = onlyAllowedVehicles(await this.repo.findAllByTenant(tenantId, rest), allowed);
    const withPlates = await Promise.all(records.map((rec) => this.withPlateNumber(rec)));
    const q = search?.trim().toLowerCase();
    if (!q) return withPlates;
    return withPlates.filter((r) =>
      [r.vehicleRegistrationNumber, r.vehiclePlateNumber, r.maintenanceType, r.serviceCategory, r.description, r.technician, r.workshop]
        .some((value) => (value ?? "").toLowerCase().includes(q)),
    );
  }

  /**
   * Fetches the RAW stored record (no plate/reg enrichment). Mutations
   * (update/transition/delete) must build on this — never on findOne's
   * enriched result — because vehiclePlateNumber/vehicleRegistrationNumber
   * are response-only fields, NOT DB columns. Persisting an enriched object
   * makes MikroORM's upsert emit those phantom columns and the insert fails
   * with "column vehiclePlateNumber ... does not exist".
   */
  private async findRaw(tenantId: string, id: string, allowed?: AllowedVehicleIds): Promise<StoredMaintenanceRecord> {
    const rec = await this.repo.findById(id, tenantId);
    // Another owner's record reads as missing, not as forbidden.
    if (!rec || rec.tenantId !== tenantId || !isVehicleAllowed(rec.vehicleId, allowed)) {
      throw new MaintenanceRecordNotFoundError();
    }
    return rec;
  }

  async findOne(tenantId: string, id: string, allowed?: AllowedVehicleIds) {
    return this.withPlateNumber(await this.findRaw(tenantId, id, allowed));
  }

  async create(tenantId: string, data: CreateMaintenanceRecordInput, allowed?: AllowedVehicleIds) {
    const vehicleId = await knownVehicleId(this.vehicleRepo, data.vehicleId, tenantId, allowed);
    const record: StoredMaintenanceRecord = {
      id: randomUUID(),
      tenantId,
      vehicleId,
      maintenanceType: data.maintenanceType,
      serviceCategory: data.serviceCategory ?? null,
      status: data.status ?? "scheduled",
      priority: data.priority,
      currency: data.currency ?? "NGN",
      description: data.description ?? null,
      scheduledDate: data.scheduledDate ?? null,
      completedDate: data.completedDate ?? null,
      cost: data.cost ?? null,
      technician: data.technician ?? null,
      workshop: data.workshop ?? null,
      notes: data.notes ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await this.repo.save(record);
    return record;
  }

  async update(
    tenantId: string,
    id: string,
    data: Partial<Omit<StoredMaintenanceRecord, "id" | "tenantId" | "createdAt">>,
    allowed?: AllowedVehicleIds,
  ) {
    const existing = await this.findRaw(tenantId, id, allowed);
    const changes = data.vehicleId
      ? { ...data, vehicleId: await knownVehicleId(this.vehicleRepo, data.vehicleId, tenantId, allowed) }
      : data;
    const updated: StoredMaintenanceRecord = { ...existing, ...changes, updatedAt: new Date() };
    await this.repo.save(updated);
    return this.withPlateNumber(updated);
  }

  async delete(tenantId: string, id: string, allowed?: AllowedVehicleIds) {
    await this.findRaw(tenantId, id, allowed);
    await this.repo.deleteById(id, tenantId);
  }

  async transition(tenantId: string, id: string, status: MaintenanceRecordStatus, allowed?: AllowedVehicleIds) {
    const existing = await this.findRaw(tenantId, id, allowed);
    const today = lagosToday();
    const updated: StoredMaintenanceRecord = {
      ...existing,
      status,
      completedDate: status === "completed" ? today : existing.completedDate,
      updatedAt: new Date(),
    };
    await this.repo.save(updated);
    return this.withPlateNumber(updated);
  }

  async summary(tenantId: string, allowed?: AllowedVehicleIds) {
    const records = onlyAllowedVehicles(await this.repo.findAllByTenant(tenantId), allowed);
    const today = lagosToday();
    return {
      total: records.length,
      scheduled: records.filter((r) => r.status === "scheduled" && !isOverdueRecord(r, today)).length,
      inProgress: records.filter((r) => r.status === "in_progress").length,
      completed: records.filter((r) => r.status === "completed").length,
      overdue: records.filter((r) => isOverdueRecord(r, today)).length,
      totalCostNgn: records.reduce((sum, r) => sum + (r.cost ?? 0), 0),
    };
  }

  async export(tenantId: string, allowed?: AllowedVehicleIds, filters?: MaintenanceRecordFilters): Promise<string> {
    const records = await this.list(tenantId, filters, allowed);
    const today = lagosToday();
    const headers = [
      "Vehicle",
      "Maintenance Type",
      "Service Category",
      "Description",
      "Status",
      "Priority",
      "Scheduled Date",
      "Completed Date",
      "Cost",
      "Currency",
      "Technician",
      "Workshop",
    ];
    return toCsv(
      records.map((r) => ({
        "Vehicle": r.vehicleRegistrationNumber ?? "",
        "Maintenance Type": humanize(r.maintenanceType),
        "Service Category": r.serviceCategory ?? "",
        "Description": r.description ?? "",
        "Status": isOverdueRecord(r, today) ? "Overdue" : humanize(r.status),
        "Priority": humanize(r.priority),
        "Scheduled Date": exportDate(r.scheduledDate),
        "Completed Date": exportDate(r.completedDate),
        "Cost": exportAmount(r.cost),
        "Currency": r.cost === null ? "" : r.currency,
        "Technician": r.technician ?? "",
        "Workshop": r.workshop ?? "",
      })),
      headers,
    );
  }
}
