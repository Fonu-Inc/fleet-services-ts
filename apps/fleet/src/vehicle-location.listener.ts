import { Inject, Injectable, Logger, OnApplicationBootstrap, Optional } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus, type EventEnvelope } from "@shared/eventbus";
import { GeofenceEvaluatorService } from "./contexts/fleet/tracking/application/geofence-evaluator.service";
import { TenantFeaturesReader } from "./tenant-features-reader.service";
import { LiveTrackingCountsService } from "./live-tracking-counts.service";
import { busVerifier } from "./verified-bus-handler";
import { ViolationsService } from "./violations.service";
import { FuelMonitorService } from "./fuel-monitor.service";
import { SPEEDING_ALERT_TYPES, SPEEDING_TRIP_GATE, speedingAlertNotifies, type SpeedingTripGate } from "./speeding-trip-gate";
import { DRIVING_SPEED_KPH } from "./violations.domain";
import {
  VEHICLE_POSITION_REPOSITORY,
  type GeoPoint,
  type VehiclePositionRepository,
} from "./contexts/fleet/tracking/domain/vehicle-position.repository";
import { errorMessage, orFallback } from "@shared/errors";

@Injectable()
export class VehicleLocationListener implements OnApplicationBootstrap {
  private readonly logger = new Logger(VehicleLocationListener.name);

  constructor(
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(VEHICLE_POSITION_REPOSITORY) private readonly positions: VehiclePositionRepository,
    @Inject(LiveTrackingCountsService) private readonly liveCounts: LiveTrackingCountsService,
    @Inject(GeofenceEvaluatorService) private readonly geofenceEvaluator: GeofenceEvaluatorService,
    @Inject(TenantFeaturesReader) private readonly features: TenantFeaturesReader,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(ViolationsService) private readonly violations: ViolationsService,
    @Inject(FuelMonitorService) private readonly fuel: FuelMonitorService,
    @Optional() @Inject(SPEEDING_TRIP_GATE) private readonly speedingTrips?: SpeedingTripGate,
  ) {}

  async onApplicationBootstrap() {
    const verified = busVerifier(this.config, this.logger);
    await this.bus.subscribe("tm.*.vehicle.location.updated", verified(async (envelope) => {
      const vehicleId = envelope.data["vehicle_id"] as string;
      if (!vehicleId) return;

      const ts = fixTimeOf(envelope);
      const deviceId = (envelope.data["device_id"] as string) || null;
      const lat = envelope.data["lat"] as number;
      const lng = envelope.data["lng"] as number;
      const speedKph = (envelope.data["speed_kph"] as number | null | undefined) ?? null;

      const point = lat != null && lng != null ? { lat, lng } : null;
      const moving = speedKph !== null && speedKph >= DRIVING_SPEED_KPH;
      const latest = await this.recordPosition(envelope.tenant_id, vehicleId, deviceId, point, ts, { ...readingsOf(envelope), moving });
      if (point && latest) await this.evaluateZones(envelope.tenant_id, vehicleId, point, speedKph, ts);
      const heading = (envelope.data["heading"] as number | null | undefined) ?? null;
      await this.evaluateViolations(envelope.tenant_id, vehicleId, point, speedKph, heading, ts, envelope.data["alarm"]);
      const fuelLevel = envelope.data["fuel_level"];
      if (typeof fuelLevel === "number") await this.evaluateFuel(envelope.tenant_id, vehicleId, fuelLevel, ts);
    }));

    // Counts live in each pod's memory, so every pod needs every fix, not its share of the durable.
    await this.bus.subscribeEveryInstance?.("tm.*.vehicle.location.updated", verified(async (envelope) => {
      const vehicleId = envelope.data["vehicle_id"] as string;
      if (!vehicleId) return;
      const ts = fixTimeOf(envelope);
      this.liveCounts.record({
        tenantId: envelope.tenant_id,
        vehicleId,
        fixedAt: new Date(Number.isFinite(ts) ? ts : Date.now()).toISOString(),
        speedKph: (envelope.data["speed_kph"] as number | null | undefined) ?? null,
      });
    }));

    // Packets without a GPS fix arrive as heartbeats; they still prove the tracker is connected.
    await this.bus.subscribeEveryInstance?.("tm.*.device.heartbeat.received", verified(async (envelope) => {
      const vehicleId = envelope.data["vehicle_id"];
      if (typeof vehicleId !== "string" || !vehicleId) return;
      const seenAt = Date.parse(envelope.occurred_at);
      this.liveCounts.seen({
        tenantId: envelope.tenant_id,
        vehicleId,
        seenAt: new Date(Number.isFinite(seenAt) ? seenAt : Date.now()).toISOString(),
      });
    }));
  }

  /** Violation rules (TD-23); a failure here must not stop the position being recorded. */
  private async evaluateViolations(
    tenantId: string,
    vehicleId: string,
    point: GeoPoint | null,
    speedKph: number | null,
    heading: number | null,
    timestamp: number,
    alarm: unknown,
  ): Promise<void> {
    await orFallback(async () => {
      await this.violations.onFix({
        tenantId,
        vehicleId,
        speedKph,
        heading,
        latitude: point?.lat ?? null,
        longitude: point?.lng ?? null,
        at: new Date(Number.isFinite(timestamp) ? timestamp : Date.now()),
        alarm,
      });
    }, undefined, (error) => this.logger.warn(`violation_evaluation_failed:${vehicleId}:${errorMessage(error)}`));
  }

  /** A fall in fuel faster than the tenant's threshold raises a fuel_drop alert. */
  private async evaluateFuel(tenantId: string, vehicleId: string, levelPercent: number, timestamp: number): Promise<void> {
    await orFallback(async () => {
      const drop = await this.fuel.onReading(tenantId, vehicleId, levelPercent, new Date(Number.isFinite(timestamp) ? timestamp : Date.now()));
      if (!drop) return;
      await this.bus.publish(`tm.${tenantId}.alert.triggered`, {
        id: crypto.randomUUID(),
        type: "alert.triggered",
        version: 1,
        occurred_at: new Date().toISOString(),
        tenant_id: tenantId,
        data: {
          alert_type: "fuel_drop",
          severity: "high",
          vehicle_id: vehicleId,
          message: `Fuel fell ${drop.dropPercent}% in ${drop.minutes} min (${drop.previousPercent}% to ${drop.currentPercent}%)`,
          previous_percent: drop.previousPercent,
          current_percent: drop.currentPercent,
          drop_percent: drop.dropPercent,
        },
      });
    }, undefined, (error) => this.logger.warn(`fuel_evaluation_failed:${vehicleId}:${errorMessage(error)}`));
  }

  /** A failed write must not stop zone evaluation or the live counts; false only when a newer fix is already stored. */
  private async recordPosition(
    tenantId: string,
    vehicleId: string,
    deviceId: string | null,
    point: GeoPoint | null,
    timestamp: number,
    readings: { fuelLevelPercent: number | null; odometerKm: number | null; moving: boolean },
  ): Promise<boolean> {
    return orFallback(async () => {
      const recordedAt = new Date(Number.isFinite(timestamp) ? timestamp : Date.now());
      return await this.positions.record({ tenantId, vehicleId, deviceId, point, recordedAt, ...readings });
    }, true, (error) => this.logger.warn(`position_record_failed:${vehicleId}:${errorMessage(error)}`));
  }

  /**
   * Zone entry, exit and dwell for the zones an operator drew on the map.
   *
   * A failure here must not stop the position being recorded — the map staying
   * live matters more than one missed alert.
   */
  private async evaluateZones(
    tenantId: string,
    vehicleId: string,
    point: GeoPoint,
    speedKph: number | null,
    timestamp: number,
  ): Promise<void> {
    await orFallback(async () => {
      const at = Number.isFinite(timestamp) ? new Date(timestamp) : undefined;
      const alerts = await this.geofenceEvaluator.evaluate({ tenantId, vehicleId, point, speedKph, at });
      // Occupancy is still tracked so zones stay accurate; only the alerts stop while geofencing is off.
      if (alerts.length && !(await this.features.isOn(tenantId, "geofences"))) return;

      for (const alert of alerts) {
        const id = crypto.randomUUID();
        if (SPEEDING_ALERT_TYPES.has(alert.type) && !(await speedingAlertNotifies(this.speedingTrips, this.logger, { tenantId, vehicleId, alertId: id }))) continue;
        await this.bus.publish(`tm.${tenantId}.alert.triggered`, {
          id,
          type: "alert.triggered",
          version: 1,
          occurred_at: new Date().toISOString(),
          tenant_id: tenantId,
          data: {
            alert_type: alert.type,
            severity: alert.severity,
            vehicle_id: alert.vehicleId,
            ...alert.details,
          },
        });
      }
    }, undefined, (error) => this.logger.warn(`geofence_evaluation_failed:${vehicleId}:${errorMessage(error)}`));
  }
}

/** The device's fix time, so a buffered upload arriving late never replaces a newer position. */
function fixTimeOf(envelope: EventEnvelope): number {
  return timestampOf(envelope.data["fix_time"]) ?? new Date(envelope.occurred_at).getTime();
}

/**
 * Fuel is only kept when it reads as a percentage; trackers that report litres
 * need the tank size to convert, which no vehicle record holds yet.
 */
export function readingsOf(envelope: EventEnvelope): { fuelLevelPercent: number | null; odometerKm: number | null } {
  const fuel = finiteNumber(envelope.data["fuel_level"]);
  const odometerM = finiteNumber(envelope.data["odometer_m"]);
  return {
    fuelLevelPercent: fuel !== null && fuel >= 0 && fuel <= 100 ? fuel : null,
    odometerKm: odometerM !== null && odometerM >= 0 ? Math.round(odometerM / 100) / 10 : null,
  };
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function timestampOf(value: unknown): number | null {
  const ms = typeof value === "string" && value ? new Date(value).getTime() : NaN;
  return Number.isFinite(ms) ? ms : null;
}
