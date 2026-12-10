import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "crypto";
import {
  MAINTENANCE_PROFILE_REPOSITORY,
  MAINTENANCE_SERVICE_CATEGORIES,
  type MaintenanceIntervalType,
  type MaintenanceMileageSource,
  type MaintenanceProfileFilters,
  type MaintenanceProfileRepository,
  type MaintenanceLifecycleStatus,
  type StoredMaintenanceProfile,
  computeLifecycleStatus,
  isRecentlyServiced,
} from "./maintenance-profile.repository";
import { exportDate, humanize } from "./utils/export-format";
import { isVehicleAllowed, onlyAllowedVehicles, type AllowedVehicleIds } from "./allowed-vehicles";
import { toCsv } from "./utils/csv";
import { lagosToday } from "./utils/lagos-date";
import { VEHICLE_REPOSITORY } from "./contexts/fleet/vehicles";
import type { VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { knownVehicleId } from "./vehicle-reference";

export class MaintenanceProfileNotFoundError extends Error {}

export type CreateMaintenanceProfileInput = {
  vehicleId: string;
  serviceType: string;
  serviceLabel: string;
  intervalType: MaintenanceIntervalType;
  mileageSource: MaintenanceMileageSource;
  intervalDays?: number | null;
  intervalMonths?: number | null;
  intervalKm?: number | null;
  lastServiceDate?: string | null;
  lastServiceMileage?: number | null;
  currentMileage?: number | null;
  nextDueDate?: string | null;
  nextDueMileage?: number | null;
};

const UPDATABLE_FIELDS = [
  "serviceType",
  "serviceLabel",
  "intervalType",
  "mileageSource",
  "intervalDays",
  "intervalMonths",
  "intervalKm",
  "lastServiceDate",
  "lastServiceMileage",
  "currentMileage",
  "nextDueDate",
  "nextDueMileage",
] as const;

@Injectable()
export class MaintenanceProfilesUseCase {
  constructor(
    @Inject(MAINTENANCE_PROFILE_REPOSITORY)
    private readonly repo: MaintenanceProfileRepository,
    @Inject(VEHICLE_REPOSITORY)
    private readonly vehicles: VehicleRepository,
  ) {}

  async list(
    tenantId: string,
    filters?: MaintenanceProfileFilters & { lifecycleStatus?: MaintenanceLifecycleStatus },
    allowed?: AllowedVehicleIds,
  ) {
    const profiles = onlyAllowedVehicles(await this.repo.findAllByTenant(tenantId, filters), allowed);
    const vehicles = await this.vehicleLabels(tenantId, profiles);
    let rows = profiles.map((p) => ({
      ...p,
      lifecycleStatus: computeLifecycleStatus(p),
      vehicleRegistrationNumber: vehicles.get(p.vehicleId)?.registrationNumber ?? null,
      vehiclePlateNumber: vehicles.get(p.vehicleId)?.plateNumber ?? null,
    }));
    if (filters?.lifecycleStatus === "completed") rows = rows.filter((p) => isRecentlyServiced(p));
    else if (filters?.lifecycleStatus) rows = rows.filter((p) => p.lifecycleStatus === filters.lifecycleStatus);
    const q = filters?.search?.trim().toLowerCase();
    if (q) {
      rows = rows.filter((p) =>
        [p.vehicleRegistrationNumber, p.vehiclePlateNumber, p.serviceType, p.serviceLabel]
          .some((value) => (value ?? "").toLowerCase().includes(q)),
      );
    }
    return rows;
  }

  private async vehicleLabels(tenantId: string, profiles: StoredMaintenanceProfile[]) {
    const ids = [...new Set(profiles.map((p) => p.vehicleId))];
    const found = await this.vehicles.findByIds(ids, tenantId);
    return new Map(found.map((v) => [v.id, { registrationNumber: v.registrationNumber, plateNumber: v.plateNumber }]));
  }

  async create(tenantId: string, data: CreateMaintenanceProfileInput) {
    const profile: StoredMaintenanceProfile = {
      id: randomUUID(),
      tenantId,
      vehicleId: await knownVehicleId(this.vehicles, data.vehicleId, tenantId),
      serviceType: data.serviceType,
      serviceLabel: data.serviceLabel,
      intervalType: data.intervalType,
      intervalDays: data.intervalDays ?? null,
      intervalMonths: data.intervalMonths ?? null,
      intervalKm: data.intervalKm ?? null,
      lastServiceDate: data.lastServiceDate ?? null,
      lastServiceMileage: data.lastServiceMileage ?? null,
      currentMileage: data.currentMileage ?? null,
      mileageSource: data.mileageSource,
      nextDueDate: data.nextDueDate ?? null,
      nextDueMileage: data.nextDueMileage ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    await this.repo.save(profile);
    return { ...profile, lifecycleStatus: computeLifecycleStatus(profile) };
  }

  private async findProfile(tenantId: string, id: string, allowed?: AllowedVehicleIds): Promise<StoredMaintenanceProfile> {
    const profile = await this.repo.findById(id, tenantId);
    // Another owner's profile reads as missing, not as forbidden.
    if (!profile || profile.tenantId !== tenantId || !isVehicleAllowed(profile.vehicleId, allowed)) {
      throw new MaintenanceProfileNotFoundError();
    }
    return profile;
  }

  async update(tenantId: string, id: string, data: Partial<CreateMaintenanceProfileInput>, allowed?: AllowedVehicleIds) {
    const profile = await this.findProfile(tenantId, id, allowed);
    const changes: Partial<StoredMaintenanceProfile> = {};
    for (const key of UPDATABLE_FIELDS) {
      if (data[key] !== undefined) (changes as Record<string, unknown>)[key] = data[key];
    }
    if (data.vehicleId !== undefined && data.vehicleId !== profile.vehicleId) {
      if (!isVehicleAllowed(data.vehicleId, allowed)) throw new MaintenanceProfileNotFoundError();
      changes.vehicleId = await knownVehicleId(this.vehicles, data.vehicleId, tenantId);
    }
    const updated: StoredMaintenanceProfile = { ...profile, ...changes, updatedAt: new Date() };
    await this.repo.save(updated);
    return { ...updated, lifecycleStatus: computeLifecycleStatus(updated) };
  }

  async delete(tenantId: string, id: string, allowed?: AllowedVehicleIds) {
    await this.findProfile(tenantId, id, allowed);
    await this.repo.deleteById(id, tenantId);
  }

  async complete(tenantId: string, id: string, allowed?: AllowedVehicleIds) {
    const profile = await this.findProfile(tenantId, id, allowed);
    const today = lagosToday();
    const updated: StoredMaintenanceProfile = {
      ...profile,
      lastServiceDate: today,
      lastServiceMileage: profile.currentMileage,
      nextDueDate: nextDueDateFrom(today, profile),
      nextDueMileage: profile.intervalKm && profile.currentMileage
        ? profile.currentMileage + profile.intervalKm
        : profile.nextDueMileage,
      updatedAt: new Date(),
    };
    await this.repo.save(updated);
    return { ...updated, lifecycleStatus: computeLifecycleStatus(updated) };
  }

  async summary(tenantId: string, allowed?: AllowedVehicleIds) {
    const profiles = onlyAllowedVehicles(await this.repo.findAllByTenant(tenantId), allowed);
    const counts = { total: profiles.length, overdue: 0, due: 0, upcoming: 0, completed: 0 };
    for (const p of profiles) {
      const status = computeLifecycleStatus(p);
      if (status === "overdue") counts.overdue++;
      else if (status === "due") counts.due++;
      else if (status === "upcoming") counts.upcoming++;
      if (isRecentlyServiced(p)) counts.completed++;
    }
    return counts;
  }

  serviceCategories() {
    return MAINTENANCE_SERVICE_CATEGORIES;
  }

  /** The rows the list shows for the same filters, under the table's column names. */
  async export(
    tenantId: string,
    allowed?: AllowedVehicleIds,
    filters?: MaintenanceProfileFilters & { lifecycleStatus?: MaintenanceLifecycleStatus },
  ): Promise<string> {
    const profiles = await this.list(tenantId, filters, allowed);
    const headers = [
      "Vehicle",
      "Service Category",
      "Status",
      "Next Due Date",
      "Next Due Mileage (km)",
      "Current Mileage (km)",
      "Mileage Source",
      "Interval",
      "Last Service Date",
    ];
    return toCsv(
      profiles.map((p) => ({
        "Vehicle": p.vehicleRegistrationNumber ?? p.vehiclePlateNumber ?? "",
        "Service Category": p.serviceLabel || humanize(p.serviceType),
        "Status": humanize(p.lifecycleStatus),
        "Next Due Date": exportDate(p.nextDueDate),
        "Next Due Mileage (km)": p.nextDueMileage ?? "",
        "Current Mileage (km)": p.currentMileage ?? "",
        "Mileage Source": p.mileageSource === "telemetry" ? "GPS" : "Manual",
        "Interval": intervalText(p),
        "Last Service Date": exportDate(p.lastServiceDate),
      })),
      headers,
    );
  }
}

/** The same text as the web table's Interval column. */
function intervalText(p: StoredMaintenanceProfile): string {
  if (p.intervalType === "mileage") return p.intervalKm ? `${p.intervalKm} km` : "";
  if (p.intervalMonths) return `${p.intervalMonths} months`;
  if (p.intervalDays) return `${p.intervalDays} days`;
  if (p.intervalKm) return `${p.intervalKm} km`;
  return "";
}

function nextDueDateFrom(today: string, profile: StoredMaintenanceProfile): string | null {
  const day = new Date(`${today}T00:00:00Z`);
  if (profile.intervalDays) day.setUTCDate(day.getUTCDate() + profile.intervalDays);
  else if (profile.intervalMonths) day.setUTCMonth(day.getUTCMonth() + profile.intervalMonths);
  else return null;
  return day.toISOString().slice(0, 10);
}
