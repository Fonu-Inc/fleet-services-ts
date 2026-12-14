import { NotFoundException, Inject } from "@nestjs/common";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { AuditLogService } from "./audit-log.service";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { ownedDriverIdsFrom } from "./contexts/fleet/drivers/domain/driver-roster";
import { BaseFleetController, FleetRequestContext } from "./base.controller";
import { ListDriversUseCase } from "./contexts/fleet/drivers";

export abstract class DriversControllerBase extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(ListDriversUseCase) protected readonly listDriversUseCase: ListDriversUseCase,
    @Inject(VEHICLE_REPOSITORY) protected readonly vehicleRepository: VehicleRepository,
  ) {
    super(auditLog, bus);
  }

  /**
   * The drivers an owner operator may see: those assigned to one of their own
   * vehicles. Tenant is the outer boundary, this is the inner one, because an
   * owner operator can hold a seat inside an enterprise or aggregator tenant.
   * Returns null for every other role, meaning no scoping beyond tenant.
   */
  protected async ownedDriverIds(
    tenantId: string,
    req: FleetRequestContext,
  ): Promise<Set<string> | null> {
    const ownerOperatorId = this.ownerOperatorIdFromRequest(req);
    if (!ownerOperatorId) return null;

    const [vehicles, drivers] = await Promise.all([
      this.vehicleRepository.findAllByOwnerOperatorId(ownerOperatorId, tenantId),
      this.listDriversUseCase.execute({ tenantId }),
    ]);
    return ownedDriverIdsFrom(
      vehicles.map((vehicle) => vehicle.id),
      (drivers as unknown as Array<Record<string, unknown>>).map((driver) => ({
        id: String(driver["id"]),
        assignedVehicleId: (driver["assignedVehicleId"] as string | null) ?? null,
      })),
    );
  }

  /** Alerts are keyed on the vehicle, so geofence scoping needs vehicle ids. */
  protected async ownedVehicleIds(
    tenantId: string,
    req: FleetRequestContext,
  ): Promise<Set<string> | null> {
    return this.ownedVehicleIdsFor(this.vehicleRepository, tenantId, req);
  }

  /**
   * A driver outside the caller's scope is reported as missing rather than
   * forbidden: telling a caller that an id exists but is not theirs is what
   * makes ids worth guessing.
   */
  protected async assertDriverInScope(
    tenantId: string,
    req: FleetRequestContext,
    driverId: string,
  ): Promise<void> {
    const owned = await this.ownedDriverIds(tenantId, req);
    if (owned && !owned.has(driverId)) {
      throw new NotFoundException("Driver not found");
    }
  }
}
