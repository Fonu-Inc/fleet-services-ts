import { Inject, Injectable, Optional } from "@nestjs/common";
import { TENANT_OWNER_OPERATOR_READER, type TenantOwnerOperatorReader } from "../../domain/ports/vehicle-quota-reader.port";
import type { FleetAssetStatus } from "@fleet/shared/domain/fleet-status";
import { FLEET_RUNTIME, type FleetRuntime } from "@fleet/shared/domain/ports/fleet-runtime.port";
import { QuotaService } from "../../../../../quota.service";
import { FleetRuleError } from "../../../shared/domain/errors/fleet-rule.error";
import { Vehicle, type FleetVehicleType, type FleetFuelType, type VehiclePurchaseType } from "../../domain/entities/vehicle.entity";
import type { VehicleCapacityUnit } from "../../domain/vehicle-capacity";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "../../domain/repositories/vehicle.repository";
import { assertRoomForActiveVehicles } from "./create-vehicle.use-case";

export type BulkImportVehicleItem = {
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
  engineNumber?: string;
  color?: string;
  engineCapacityCc?: number;
  purchaseType?: VehiclePurchaseType;
  tenantId?: string;
  status?: FleetAssetStatus;
};

export type BulkImportVehiclesCommand = {
  tenantId?: string;
  /** Set when an owner operator imports, so the vehicles created are theirs. */
  ownerOperatorId?: string;
  items: BulkImportVehicleItem[];
  /** Vehicles this import creates wait for their papers, as one added on its own does. */
  papersRequired?: boolean;
};

@Injectable()
export class BulkImportVehiclesUseCase {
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

  async execute(command: BulkImportVehiclesCommand) {
    let created = 0;
    let updated = 0;
    const records: ReturnType<Vehicle["toPrimitives"]>[] = [];
    const createdIds: string[] = [];
    const tenantId = (command.tenantId ?? this.runtime.getDefaultTenantId()).trim();
    const rows = await this.matchExisting(command.items, tenantId);
    const ownerOperatorId = command.ownerOperatorId ?? (await this.owners?.ownerOperatorOf(tenantId)) ?? null;

    // Whole file refused, as with devices: a partial import leaves a spreadsheet to reconcile.
    const activations = rows.filter(
      ({ item, existingVehicle }) =>
        (item.status ?? existingVehicle?.status ?? "active") === "active" && existingVehicle?.status !== "active",
    ).length;
    await assertRoomForActiveVehicles(this.vehicleRepository, this.quotaService, tenantId, activations);

    for (const { item, registrationNumber, existingVehicle } of rows) {
      const plateNumber = item.plateNumber?.trim() || undefined;
      if (existingVehicle) {
        const updatedVehicle = existingVehicle.update({
          plateNumber,
          registrationNumber,
          vin: item.vin,
          make: item.make,
          model: item.model,
          year: item.year,
          type: item.type,
          fuelType: item.fuelType,
          capacity: item.capacity,
          capacityUnit: item.capacityUnit,
          engineNumber: item.engineNumber,
          color: item.color,
          engineCapacityCc: item.engineCapacityCc,
          purchaseType: item.purchaseType,
          tenantId,
          status: item.status ?? existingVehicle.status,
        });
        await this.vehicleRepository.save(updatedVehicle);
        records.push(updatedVehicle.toPrimitives());
        updated += 1;
        continue;
      }

      const createdVehicle = Vehicle.create({
        id: this.runtime.generateId(),
        plateNumber: plateNumber ?? registrationNumber,
        registrationNumber,
        vin: item.vin ?? null,
        make: item.make ?? null,
        model: item.model,
        year: item.year ?? null,
        type: item.type ?? null,
        fuelType: item.fuelType ?? null,
        capacity: item.capacity ?? null,
        capacityUnit: item.capacityUnit ?? null,
        engineNumber: item.engineNumber ?? null,
        color: item.color ?? null,
        engineCapacityCc: item.engineCapacityCc ?? null,
        purchaseType: item.purchaseType ?? null,
        tenantId,
        status: item.status ?? "active",
        assignedDriverId: null,
        ownerOperatorId,
        gpsDevice: null,
      });
      await this.vehicleRepository.save(createdVehicle);
      records.push(createdVehicle.toPrimitives());
      createdIds.push(createdVehicle.id);
      created += 1;
    }
    if (command.papersRequired) await this.vehicleRepository.requirePapers?.(createdIds, tenantId);

    return {
      created,
      updated,
      total: records.length,
      records,
    };
  }

  private async matchExisting(items: BulkImportVehicleItem[], tenantId: string) {
    const seen = new Set<string>();
    const rows = [];
    for (const item of items) {
      const registrationNumber = (item.registrationNumber?.trim() || item.plateNumber?.trim()) ?? "";
      const key = registrationNumber.toUpperCase();
      if (key && seen.has(key)) {
        throw new FleetRuleError(`plate ${key} appears more than once in the file`);
      }
      seen.add(key);
      const existingVehicle = await this.vehicleRepository.findByPlateNumber(registrationNumber, tenantId);
      rows.push({ item, registrationNumber, existingVehicle });
    }
    return rows;
  }
}
