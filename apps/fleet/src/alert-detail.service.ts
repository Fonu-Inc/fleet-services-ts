import { Inject, Injectable } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import type { Alert } from "./contexts/fleet/alerts/domain/alert.entity";
import { alertPosition } from "./contexts/fleet/tracking/domain/alert-position";
import { regionForPosition, UNKNOWN_REGION } from "./contexts/fleet/reports/domain/region-from-position";
import { DRIVER_REPOSITORY, type DriverRepository } from "./contexts/fleet/drivers/domain/repositories/driver.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { GEOFENCE_ZONE_REPOSITORY, type GeofenceZoneRepository, type StoredGeofenceZone } from "./geofence-zone.repository";
import type { Violation, ViolationRule } from "./violations.domain";
import { VIOLATIONS_REPOSITORY, type ViolationsRepository } from "./violations.repository";

const VIOLATION_TYPE_LABEL: Record<string, string> = {
  overspeeding: "Overspeeding",
  harsh_braking: "Harsh braking",
  harsh_acceleration: "Harsh acceleration",
  harsh_cornering: "Harsh cornering",
  restricted_hours: "Driving in restricted hours",
};

export type AlertZone = {
  id: string;
  name: string;
  category: string;
  entryAlerts: boolean;
  exitAlerts: boolean;
  dwellMinutes: number | null;
  speedLimitKph: number | null;
};

export type AlertViolation = {
  id: string;
  ruleId: string;
  ruleName: string;
  ruleType: string;
  ruleTypeLabel: string;
  ruleDescription: string | null;
  threshold: string;
  recordedValue: string;
  occurredAt: string;
  status: string;
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function num(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function sameLabel(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Why the alert fired, in one sentence, from the rule or zone settings that raised it. */
export function alertReason(
  alert: Pick<Alert, "type" | "details">,
  zone: AlertZone | null,
  violation: AlertViolation | null,
): string | null {
  const d = alert.details ?? {};
  const zoneName = zone?.name ?? text(d["zoneName"]) ?? text(d["geofence_name"]) ?? "the zone";
  switch (alert.type) {
    case "geofence_entry":
      return `The vehicle entered ${zoneName}, which has entry alerts on.`;
    case "geofence_exit":
      return `The vehicle left ${zoneName}, which has exit alerts on.`;
    case "geofence_dwell": {
      const allowed = zone?.dwellMinutes;
      const stayed = num(d["minutesInside"]);
      return `${zoneName} allows ${allowed ?? "a set number of"} minutes inside${stayed === null ? "" : `; the vehicle had been there ${stayed} minutes`}.`;
    }
    case "geofence_speeding": {
      const limit = num(d["limitKph"]) ?? zone?.speedLimitKph;
      const speed = num(d["speedKph"]);
      return `${zoneName} has a ${limit ?? "set"} km/h speed limit${speed === null ? "" : `; the vehicle was doing ${Math.round(speed)} km/h`}.`;
    }
    case "road_speeding": {
      const road = text(d["roadName"]) ?? "this road";
      const limit = num(d["limitKph"]);
      const speed = num(d["speedKph"]);
      const source = text(d["limitSource"]) === "default" ? " (the usual limit for this kind of road)" : "";
      return `The limit on ${road} is ${limit ?? "unknown"} km/h${source}${speed === null ? "" : `; the vehicle was doing ${Math.round(speed)} km/h`}.`;
    }
    case "route_deviation": {
      const corridor = num(d["corridorMeters"]);
      return `The vehicle went more than ${corridor ?? "the allowed"} metres off its job's route.`;
    }
    case "violation":
      if (!violation) {
        const rule = text(d["rule_name"]);
        return rule ? `Violation rule "${rule}" fired.` : null;
      }
      return `Rule "${violation.ruleName}"${sameLabel(violation.ruleName, violation.ruleTypeLabel) ? "" : ` (${violation.ruleTypeLabel})`} is set to ${violation.threshold}; the vehicle recorded ${violation.recordedValue}.`;
    case "tracker_offline":
      return "Nothing has arrived from the tracker since its last contact: no position and no status report.";
    case "vehicle_document_expired": {
      const name = text(d["document_name"]) ?? text(d["document_type"]) ?? "A vehicle document";
      const expiry = text(d["expiry_date"]);
      return `${name} expired${expiry ? ` on ${expiry}` : ""}.`;
    }
    default:
      return text(d["message"]);
  }
}

/** One alert with everything needed to say what happened, when, where and why. */
@Injectable()
export class AlertDetailService {
  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly drivers: DriverRepository,
    @Inject(GEOFENCE_ZONE_REPOSITORY) private readonly zones: GeofenceZoneRepository,
    @Inject(VIOLATIONS_REPOSITORY) private readonly violations: ViolationsRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  async describe(alert: Alert) {
    const d = alert.details ?? {};
    const zoneId = text(d["zoneId"]) ?? text(d["zone_id"]) ?? text(d["geofence_id"]);
    const violationId = text(d["violation_id"]);
    const [vehicle, driver, zone, violation] = await Promise.all([
      alert.vehicleId ? this.vehicles.findById(alert.vehicleId, alert.tenantId) : null,
      alert.driverId ? this.drivers.findById(alert.driverId, alert.tenantId) : null,
      zoneId ? this.zones.findById(zoneId, alert.tenantId) : null,
      violationId ? this.violations.findViolation(alert.tenantId, violationId) : null,
    ]);
    const rule = violation ? await this.violations.findRule(alert.tenantId, violation.ruleId) : null;

    const zoneView = zone ? toZone(zone) : null;
    const violationView = violation ? toViolation(violation, rule) : null;
    const position = alertPosition(d);
    const latitude = position.latitude ?? violation?.latitude ?? null;
    const longitude = position.longitude ?? violation?.longitude ?? null;
    const region = regionForPosition(latitude, longitude);
    return {
      vehicle: vehicle
        ? {
            id: vehicle.id,
            plateNumber: vehicle.plateNumber,
            make: vehicle.make,
            model: vehicle.model,
            label: [vehicle.make, vehicle.model, vehicle.plateNumber].filter(Boolean).join(" "),
          }
        : null,
      driver: driver ? { id: driver.id, name: driver.name } : null,
      zone: zoneView,
      violation: violationView,
      latitude,
      longitude,
      placeName: region === UNKNOWN_REGION ? null : region,
      escalateAfterMinutes: this.config.fleet.alertEscalationMinutes,
      occurredAt: text(d["at"]) ?? violation?.occurredAt.toISOString() ?? alert.triggeredAt.toISOString(),
      reason: alertReason(alert, zoneView, violationView),
    };
  }
}

function toZone(zone: StoredGeofenceZone): AlertZone {
  return {
    id: zone.id,
    name: zone.name,
    category: zone.category,
    entryAlerts: zone.entryAlertsEnabled,
    exitAlerts: zone.exitAlertsEnabled,
    dwellMinutes: zone.dwellAlertsEnabled ? zone.dwellMinutes : null,
    speedLimitKph: zone.speedLimitEnabled ? zone.speedLimitKph : null,
  };
}

function toViolation(violation: Violation, rule: ViolationRule | null): AlertViolation {
  return {
    id: violation.id,
    ruleId: violation.ruleId,
    ruleName: rule?.name ?? violation.ruleName,
    ruleType: violation.type,
    ruleTypeLabel: VIOLATION_TYPE_LABEL[violation.type] ?? violation.type,
    ruleDescription: rule?.description ?? null,
    threshold: violation.threshold,
    recordedValue: violation.recordedValue,
    occurredAt: violation.occurredAt.toISOString(),
    status: violation.status,
  };
}
