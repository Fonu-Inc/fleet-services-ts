import { BadRequestException, Inject, Injectable, Logger } from "@nestjs/common";
import { isInsideNigeria } from "@shared/nigeria";
import { randomUUID } from "crypto";
import {
  GEOFENCE_ZONE_REPOSITORY,
  type GeofenceZoneRepository,
  type GeofenceZoneFilters,
  type GeoCoordinate,
  type GeofenceZoneStatus,
  type StoredGeofenceZone,
} from "./geofence-zone.repository";
import { QuotaService } from "./quota.service";
import {
  ZONE_OCCUPANCY_REPOSITORY,
  type ZoneOccupancyRepository,
} from "./contexts/fleet/tracking/domain/zone-occupancy.repository";
import { errorMessage, orFallback } from "@shared/errors";

export class GeofenceZoneNotFoundError extends Error {}

type GeofenceZoneInput = {
  name: string;
  description?: string | null;
  zoneType?: string;
  shape?: "CIRCLE" | "POLYGON";
  center?: { latitude: number; longitude: number } | null;
  coordinates: GeoCoordinate[];
  radiusMeters?: number | null;
  category?: string;
  entryAlertsEnabled?: boolean;
  exitAlertsEnabled?: boolean;
  dwellAlertsEnabled?: boolean;
  dwellMinutes?: number | null;
  speedLimit?: { enabled?: boolean; limitKph?: number | null };
  schedule?: { enabled?: boolean; timezone?: string | null; days?: string[]; startTime?: string | null; endTime?: string | null };
  assignedVehicleIds?: string[];
};

function assertZoneInsideNigeria(data: Partial<GeofenceZoneInput>): void {
  const points: unknown[][] = (data.coordinates ?? []).map((pair) => (Array.isArray(pair) ? [pair[1], pair[0]] : []));
  if (data.center) points.push([data.center.latitude, data.center.longitude]);
  const valid = (value: unknown, limit: number) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;
  if (!points.every(([lat, lng]) => valid(lat, 90) && valid(lng, 180))) {
    throw new BadRequestException("Zone coordinates must be valid latitude and longitude numbers");
  }
  if (!points.every(([lat, lng]) => isInsideNigeria(lat, lng))) throw new BadRequestException("Zone must be inside Nigeria");
}

/** Maps the flat, MikroORM-shaped repository record into the nested API response shape the UI expects. */
export function toApiShape(zone: StoredGeofenceZone) {
  // Same rule as the geom trigger: a zero radius with a center is a polygon zone.
  const isCircle = zone.centerLatitude != null && zone.centerLongitude != null && (zone.radiusMeters ?? 0) > 0;
  const shape = isCircle ? ("CIRCLE" as const) : ("POLYGON" as const);
  return {
    id: zone.id,
    tenantId: zone.tenantId,
    name: zone.name,
    description: zone.description,
    zoneType: zone.zoneType,
    shape,
    center: shape === "CIRCLE" ? { latitude: zone.centerLatitude as number, longitude: zone.centerLongitude as number } : null,
    coordinates: zone.coordinates,
    radiusMeters: zone.radiusMeters,
    status: zone.status,
    category: zone.category,
    alerts: {
      entry: zone.entryAlertsEnabled,
      exit: zone.exitAlertsEnabled,
      dwell: zone.dwellAlertsEnabled,
      dwellMinutes: zone.dwellMinutes,
      speedLimit: {
        enabled: zone.speedLimitEnabled,
        limitKph: zone.speedLimitKph,
      },
    },
    schedule: {
      enabled: zone.scheduleEnabled,
      timezone: zone.scheduleTimezone,
      days: zone.scheduleDays,
      startTime: zone.scheduleStartTime,
      endTime: zone.scheduleEndTime,
    },
    assignedVehicleIds: zone.assignedVehicleIds,
    createdAt: zone.createdAt,
    updatedAt: zone.updatedAt,
  };
}

@Injectable()
export class GeofenceZonesUseCase {
  private readonly logger = new Logger(GeofenceZonesUseCase.name);

  constructor(
    @Inject(GEOFENCE_ZONE_REPOSITORY)
    private readonly repo: GeofenceZoneRepository,
    @Inject(QuotaService)
    private readonly quotaService: QuotaService,
    @Inject(ZONE_OCCUPANCY_REPOSITORY)
    private readonly occupancy: ZoneOccupancyRepository,
  ) {}

  async list(tenantId: string, filters?: GeofenceZoneFilters) {
    const zones = await this.repo.findAllByTenant(tenantId, filters ?? { status: "ACTIVE" });
    return zones.map(toApiShape);
  }

  async get(tenantId: string, id: string) {
    const zone = await this.repo.findById(id, tenantId);
    if (!zone || zone.tenantId !== tenantId) throw new GeofenceZoneNotFoundError();
    return toApiShape(zone);
  }

  async create(tenantId: string, data: GeofenceZoneInput) {
    assertZoneInsideNigeria(data);
    // The plan card shows geofencing "up to 5 zones", so the limit is a quota
    // even though it reads as a feature. The quota is authoritative; the
    // feature limit mirrors it rather than being a second number to keep in step.
    // Active zones only: an archived zone does not occupy a plan seat.
    const existing = await this.repo.findAllByTenant(tenantId, { status: "ACTIVE" });
    await this.quotaService.assertWithinQuota(tenantId, "geofences", existing.length);

    const id = randomUUID();
    const now = new Date();
    const zone: StoredGeofenceZone = {
      id,
      tenantId,
      name: data.name,
      description: data.description ?? null,
      zoneType: data.zoneType ?? "general",
      coordinates: data.coordinates,
      centerLatitude: data.center?.latitude ?? null,
      centerLongitude: data.center?.longitude ?? null,
      radiusMeters: data.radiusMeters ?? null,
      status: "ACTIVE" as GeofenceZoneStatus,
      category: data.category ?? "general",
      entryAlertsEnabled: data.entryAlertsEnabled ?? true,
      exitAlertsEnabled: data.exitAlertsEnabled ?? true,
      dwellAlertsEnabled: data.dwellAlertsEnabled ?? false,
      dwellMinutes: data.dwellMinutes ?? null,
      speedLimitEnabled: data.speedLimit?.enabled ?? false,
      speedLimitKph: data.speedLimit?.limitKph ?? null,
      scheduleEnabled: data.schedule?.enabled ?? false,
      scheduleTimezone: data.schedule?.timezone ?? null,
      scheduleDays: data.schedule?.days ?? [],
      scheduleStartTime: data.schedule?.startTime ?? null,
      scheduleEndTime: data.schedule?.endTime ?? null,
      assignedVehicleIds: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.save(zone);
    if (data.assignedVehicleIds?.length) {
      await this.repo.setVehicleAssignments(id, tenantId, data.assignedVehicleIds);
      zone.assignedVehicleIds = data.assignedVehicleIds;
    }
    await this.syncOccupancy(tenantId, id);
    return toApiShape(zone);
  }

  async update(tenantId: string, id: string, data: Partial<GeofenceZoneInput> & { status?: GeofenceZoneStatus }) {
    assertZoneInsideNigeria(data);
    const zone = await this.repo.findById(id, tenantId);
    if (!zone || zone.tenantId !== tenantId) throw new GeofenceZoneNotFoundError();

    const updated: StoredGeofenceZone = {
      ...zone,
      name: data.name ?? zone.name,
      description: data.description !== undefined ? data.description : zone.description,
      zoneType: data.zoneType ?? zone.zoneType,
      coordinates: data.coordinates ?? zone.coordinates,
      centerLatitude: data.center !== undefined ? (data.center?.latitude ?? null) : zone.centerLatitude,
      centerLongitude: data.center !== undefined ? (data.center?.longitude ?? null) : zone.centerLongitude,
      radiusMeters: data.radiusMeters !== undefined ? data.radiusMeters : zone.radiusMeters,
      status: data.status ?? zone.status,
      category: data.category ?? zone.category,
      entryAlertsEnabled: data.entryAlertsEnabled ?? zone.entryAlertsEnabled,
      exitAlertsEnabled: data.exitAlertsEnabled ?? zone.exitAlertsEnabled,
      dwellAlertsEnabled: data.dwellAlertsEnabled ?? zone.dwellAlertsEnabled,
      dwellMinutes: data.dwellMinutes !== undefined ? data.dwellMinutes : zone.dwellMinutes,
      speedLimitEnabled: data.speedLimit?.enabled ?? zone.speedLimitEnabled,
      speedLimitKph: data.speedLimit?.limitKph !== undefined ? data.speedLimit.limitKph : zone.speedLimitKph,
      scheduleEnabled: data.schedule?.enabled ?? zone.scheduleEnabled,
      scheduleTimezone: data.schedule?.timezone !== undefined ? data.schedule.timezone : zone.scheduleTimezone,
      scheduleDays: data.schedule?.days ?? zone.scheduleDays,
      scheduleStartTime: data.schedule?.startTime !== undefined ? data.schedule.startTime : zone.scheduleStartTime,
      scheduleEndTime: data.schedule?.endTime !== undefined ? data.schedule.endTime : zone.scheduleEndTime,
      updatedAt: new Date(),
    };
    await this.repo.save(updated);
    if (data.assignedVehicleIds) {
      await this.repo.setVehicleAssignments(id, tenantId, data.assignedVehicleIds);
      updated.assignedVehicleIds = data.assignedVehicleIds;
    }
    await this.syncOccupancy(tenantId, id);
    return toApiShape(updated);
  }

  async delete(tenantId: string, id: string) {
    const zone = await this.repo.findById(id, tenantId);
    if (!zone || zone.tenantId !== tenantId) throw new GeofenceZoneNotFoundError();
    await this.repo.save({ ...zone, status: "ARCHIVED", updatedAt: new Date() });
    await this.syncOccupancy(tenantId, id);
  }

  async setVehicleAssignments(tenantId: string, id: string, vehicleIds: string[]) {
    const zone = await this.repo.findById(id, tenantId);
    if (!zone || zone.tenantId !== tenantId) throw new GeofenceZoneNotFoundError();
    await this.repo.setVehicleAssignments(id, tenantId, vehicleIds);
    await this.syncOccupancy(tenantId, id);
    return toApiShape({ ...zone, assignedVehicleIds: vehicleIds });
  }

  /** The zone is already saved; a failed sync is corrected by the next fixes, so it only warns. */
  private async syncOccupancy(tenantId: string, zoneId: string): Promise<void> {
    await orFallback(async () => {
      await this.occupancy.syncZone(tenantId, zoneId);
    }, undefined, (error) => this.logger.warn(`zone_occupancy_sync_failed:${zoneId}:${errorMessage(error)}`));
  }
}
