import { Inject } from "@nestjs/common";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController } from "./base.controller";
import {
  VEHICLE_POSITION_REPOSITORY,
  type VehiclePosition,
  type VehiclePositionRepository,
} from "./contexts/fleet/tracking/domain/vehicle-position.repository";

export abstract class VehiclesControllerBase extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(VEHICLE_POSITION_REPOSITORY) protected readonly positions: VehiclePositionRepository,
  ) {
    super(auditLog, bus);
  }

  /** Fuel and odometer as the vehicle's tracker last reported them; null until it reports one. */
  protected async withLatestReadings<V extends { id: string }>(tenantId: string, vehicleIds: string[], loading: Promise<V[]>) {
    const [vehicles, positions] = await Promise.all([
      loading,
      this.positions.findByVehicleIds(tenantId, vehicleIds).catch(() => new Map<string, VehiclePosition>()),
    ]);
    return vehicles.map((vehicle) => ({
      ...vehicle,
      fuelLevelPercent: positions.get(vehicle.id)?.fuelLevelPercent ?? null,
      odometerKm: positions.get(vehicle.id)?.odometerKm ?? null,
    }));
  }
}
