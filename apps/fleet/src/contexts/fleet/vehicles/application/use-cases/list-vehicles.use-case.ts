import { Inject, Injectable } from "@nestjs/common";
import {
  VEHICLE_REPOSITORY,
  type VehicleFilters,
  type VehicleRepository,
} from "../../domain/repositories/vehicle.repository";
import type { Vehicle } from "../../domain/entities/vehicle.entity";
import {
  DRIVER_REPOSITORY,
  type DriverRepository,
} from "../../../drivers/domain/repositories/driver.repository";

@Injectable()
export class ListVehiclesUseCase {
  constructor(
    @Inject(VEHICLE_REPOSITORY)
    private readonly vehicleRepository: VehicleRepository,
    @Inject(DRIVER_REPOSITORY)
    private readonly driverRepository: DriverRepository,
  ) {}

  async execute(filters: VehicleFilters) {
    return this.withDriverNames(await this.find(filters));
  }

  /** Without driver names, so a caller can read more alongside withDriverNames. */
  find(filters: VehicleFilters) {
    return this.vehicleRepository.findAll(filters);
  }

  /** Counted in the database, without loading a single vehicle. */
  countByStatus(tenantId: string, ownerOperatorId?: string) {
    return this.vehicleRepository.countByStatus(tenantId, ownerOperatorId);
  }

  /** One page without driver names, with the total that matches the filters. */
  async findPage(filters: VehicleFilters, page: number, limit: number) {
    const found = await this.vehicleRepository.findPage(filters, (page - 1) * limit, limit);
    return {
      vehicles: found.items,
      meta: { total: found.total, page, limit, totalPages: Math.max(1, Math.ceil(found.total / limit)) },
    };
  }

  async withDriverNames(vehicles: Vehicle[]) {
    const primitives = vehicles.map((v) => v.toPrimitives());

    // Scope each driver lookup by its owning vehicle's own tenantId (not
    // filters.tenantId, which may be unset for an admin cross-tenant list).
    const idsByTenant = new Map<string, Set<string>>();
    for (const vehicle of primitives) {
      if (!vehicle.assignedDriverId) continue;
      const ids = idsByTenant.get(vehicle.tenantId) ?? new Set<string>();
      idsByTenant.set(vehicle.tenantId, ids.add(vehicle.assignedDriverId));
    }
    const drivers = await Promise.all(
      [...idsByTenant].map(([tenantId, ids]) => this.driverRepository.findByIds([...ids], tenantId)),
    );
    const driverMap = new Map(drivers.flat().map((driver) => [driver.id, driver.name]));

    return primitives.map((v) => ({
      ...v,
      assignedDriverName: v.assignedDriverId ? (driverMap.get(v.assignedDriverId) ?? null) : null,
      fuelLevelPercent: null as number | null,
    }));
  }
}
