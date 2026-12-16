import { Inject, Injectable, Optional } from "@nestjs/common";
import { TENANT_OWNER_OPERATOR_READER, type TenantOwnerOperatorReader } from "../../domain/ports/vehicle-quota-reader.port";
import { FleetRuleError } from "../../../shared/domain/errors/fleet-rule.error";
import type { FleetAssetStatus } from "@fleet/shared/domain/fleet-status";
import { FLEET_RUNTIME, type FleetRuntime } from "@fleet/shared/domain/ports/fleet-runtime.port";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../domain/repositories/vehicle.repository";
import { FleetQuotaExceededError, QuotaService } from "../../../../../quota.service";
import { Vehicle, type FleetVehicleType, type FleetFuelType, type VehiclePurchaseType } from "../../domain/entities/vehicle.entity";
import type { VehicleCapacityUnit } from "../../domain/vehicle-capacity";
import { on, rethrowAs } from "@shared/errors";

export class VehicleQuotaExceededError extends Error {
  constructor(
    readonly limit: number,
    readonly current: number,
  ) {
    super(`Plan allows ${limit} active vehicles and ${current} are already active`);
  }
}

export type CreateVehicleCommand = {
  plateNumber?: string;
  registrationNumber?: string;
  vin?: string;
  make?: string;
  model: string;
  year?: number;
  type?: FleetVehicleType;
  fuelType?: FleetFuelType;
  capacity?: number;
  capacityUnit?: VehicleCapacityUnit;
  engineNumber?: string | null;
  color?: string | null;
  engineCapacityCc?: number | null;
  purchaseType?: VehiclePurchaseType | null;
  tenantId?: string;
  status?: FleetAssetStatus;
  /** Set when an owner operator adds the vehicle, so it appears in their own list. */
  ownerOperatorId?: string;
  /** Added in the app: the licence, proof of ownership and roadworthiness certificate must clear first. */
  papersRequired?: boolean;
};

@Injectable()
export class CreateVehicleUseCase {
  constructor(
    @Inject(VEHICLE_REPOSITORY)
    private readonly vehicleRepository: VehicleRepository,
    @Inject(FLEET_RUNTIME)
    private readonly runtime: FleetRuntime,
    @Inject(QuotaService)
    private readonly quotaService: QuotaService,
    @Optional() @Inject(TENANT_OWNER_OPERATOR_READER)
    private readonly owners?: TenantOwnerOperatorReader,
  ) {}

  async execute(command: CreateVehicleCommand) {
    const tenantId = command.tenantId ?? this.runtime.getDefaultTenantId();
    const status = command.status ?? "active";

    // Either field alone identifies the vehicle; the other falls back to it.
    const plateNumber = command.plateNumber?.trim() || command.registrationNumber?.trim();
    const registrationNumber = command.registrationNumber?.trim() || plateNumber;
    for (const identifier of new Set([plateNumber, registrationNumber])) {
      if (identifier && (await this.vehicleRepository.findByPlateNumber(identifier, tenantId))) {
        throw new FleetRuleError(`vehicle with plate ${identifier.toUpperCase()} already exists`);
      }
    }

    // Only an active vehicle consumes the plan allowance, so creating an
    // inactive record stays permitted at the ceiling.
    if (status === "active") {
      await assertRoomForActiveVehicles(this.vehicleRepository, this.quotaService, tenantId, 1);
    }

    const vehicle = Vehicle.create({
      id: this.runtime.generateId(),
      plateNumber: plateNumber ?? "",
      registrationNumber,
      vin: command.vin ?? null,
      make: command.make ?? null,
      model: command.model,
      year: command.year ?? null,
      type: command.type ?? null,
      fuelType: command.fuelType ?? null,
      capacity: command.capacity ?? null,
      capacityUnit: command.capacityUnit ?? null,
      engineNumber: command.engineNumber ?? null,
      color: command.color ?? null,
      engineCapacityCc: command.engineCapacityCc ?? null,
      purchaseType: command.purchaseType ?? null,
      tenantId,
      status,
      assignedDriverId: null,
      ownerOperatorId: command.ownerOperatorId ?? (await this.owners?.ownerOperatorOf(tenantId)) ?? null,
      gpsDevice: null,
    });

    await this.vehicleRepository.save(vehicle);
    if (command.papersRequired) await this.vehicleRepository.requirePapers?.([vehicle.id], tenantId);
    return vehicle.toPrimitives();
  }
}

/**
 * Counts active vehicles, not every vehicle ever created: a decommissioned
 * vehicle does not occupy a seat on the plan.
 */
export async function assertRoomForActiveVehicles(
  vehicleRepository: VehicleRepository,
  quotaService: QuotaService,
  tenantId: string,
  additional: number,
): Promise<void> {
  if (additional <= 0) return;

  await rethrowAs(
    () => quotaService.assertRoomFor(tenantId, "vehicles", () => vehicleRepository.countActiveByTenant(tenantId), additional),
    [on(FleetQuotaExceededError, (error) => new VehicleQuotaExceededError(error.limit, error.current))],
  );
}
