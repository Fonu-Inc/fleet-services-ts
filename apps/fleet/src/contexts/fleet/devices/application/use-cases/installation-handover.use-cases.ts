import { Inject, Injectable, Optional } from "@nestjs/common";
import { ComplianceDocumentsUseCase, type VehiclePaper } from "../../../../../compliance-documents.use-case";
import { FleetRuleError } from "../../../shared/domain/errors/fleet-rule.error";
import { VehicleNotFoundError } from "../../../vehicles/domain/errors/vehicle-not-found.error";
import { CreateVehicleUseCase } from "../../../vehicles/application/use-cases/create-vehicle.use-case";
import { FLEET_VEHICLE_TYPES, type FleetVehicleType } from "../../../vehicles/domain/entities/vehicle.entity";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../../vehicles/domain/repositories/vehicle.repository";
import { DEVICE_IDENTITY_EVENT_PUBLISHER, type DeviceIdentityEventPublisher } from "../../domain/ports/device-identity-event.publisher";
import { emitDeviceIdentity } from "./device-identity-emit";
import type { Device } from "../../domain/entities/device.entity";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../domain/repositories/device.repository";
import { AssignDeviceToVehicleUseCase } from "./assign-device-to-vehicle.use-case";
import { RetryTraccarRegistrationsUseCase } from "./retry-traccar-registrations.use-case";
import { StartDeviceVerificationUseCase } from "./start-device-verification.use-case";

export type VerificationStartOutcome = "started" | "skipped" | "refused" | "missing";

export type VerificationStart = { deviceId: string; outcome: VerificationStartOutcome; reason?: string };

export type OnboardedVehicle = {
  registrationNumber: string;
  vehicleType?: string | null;
  make?: string | null;
  model: string;
  year?: number | null;
  chassisNumber?: string | null;
  papers?: VehiclePaper[];
};

const VIN = /^[A-HJ-NPR-Z0-9]{17}$/i;

function vehicleType(value?: string | null): FleetVehicleType | undefined {
  return FLEET_VEHICLE_TYPES.find((type) => type === (value === "car" ? "sedan" : value));
}

/** Onboarding accepts values fleet does not; those are left out rather than failing the handover. */
function fleetYear(year?: number | null): number | undefined {
  const latest = new Date().getFullYear() + 1;
  return year && Number.isInteger(year) && year >= 1990 && year <= latest ? year : undefined;
}

function alreadyVerifying(device: Device): boolean {
  return device.verificationStatus === "waiting" || device.verificationStatus === "verified";
}

@Injectable()
export class InstallationHandoverUseCases {
  constructor(
    @Inject(DEVICE_REPOSITORY) private readonly devices: DeviceRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(StartDeviceVerificationUseCase) private readonly startVerification: StartDeviceVerificationUseCase,
    @Inject(CreateVehicleUseCase) private readonly createVehicle: CreateVehicleUseCase,
    @Inject(AssignDeviceToVehicleUseCase) private readonly assignDevice: AssignDeviceToVehicleUseCase,
    @Inject(RetryTraccarRegistrationsUseCase) private readonly registration: RetryTraccarRegistrationsUseCase,
    @Optional() @Inject(DEVICE_IDENTITY_EVENT_PUBLISHER) private readonly identities?: DeviceIdentityEventPublisher,
    @Optional() @Inject(ComplianceDocumentsUseCase) private readonly compliance?: Pick<ComplianceDocumentsUseCase, "syncVehiclePapers">,
  ) {}

  async beginVerification(tenantId: string, deviceIds: string[], reconcile = false): Promise<VerificationStart[]> {
    const found = new Map((await this.devices.findByIds(tenantId, deviceIds)).map((device) => [device.id, device]));
    const results: VerificationStart[] = [];
    for (const deviceId of deviceIds) results.push(await this.beginOne(tenantId, deviceId, found.get(deviceId), reconcile));
    return results;
  }

  /** Idempotent: one vehicle per registration, and a device already on it stays. */
  async handOver(tenantId: string, unit: { deviceId: string; vehicle: OnboardedVehicle }) {
    const vehicleId = await this.vehicleFor(tenantId, unit.vehicle);
    const device = await this.assignDevice.execute({ tenantId, deviceId: unit.deviceId, vehicleId });
    if (unit.vehicle.papers?.length) await this.compliance?.syncVehiclePapers(tenantId, vehicleId, unit.vehicle.papers);
    return { vehicleId, deviceId: device.id, lifecycleStatus: device.lifecycleStatus };
  }

  /** A paper that passed its check in the app becomes the vehicle's compliance document. */
  async recordPapers(tenantId: string, vehicleId: string, papers: VehiclePaper[]): Promise<void> {
    if (!(await this.vehicles.findById(vehicleId, tenantId))) throw new VehicleNotFoundError(vehicleId);
    await this.compliance?.syncVehiclePapers(tenantId, vehicleId, papers);
  }

  private async beginOne(tenantId: string, deviceId: string, device: Device | undefined, reconcile: boolean): Promise<VerificationStart> {
    if (!device) return { deviceId, outcome: "missing" };
    if (reconcile) {
      const waitingOrFailed = device.verificationStatus === "waiting" || device.verificationStatus === "failed";
      const settled = device.verificationStatus === "verified" || (!!device.traccarDeviceId && waitingOrFailed);
      const deferred = !device.traccarDeviceId && device.provisionStatus === "failed"
        && (!device.provisionNextAttemptAt || Date.parse(device.provisionNextAttemptAt) > Date.now());
      if (settled || deferred) return { deviceId, outcome: "skipped" };
    }
    try {
      const needsRegistration = !device.traccarDeviceId && device.verificationStatus !== "verified";
      if (needsRegistration) {
        device.assertCanBeginVerification();
        await this.registration.registerOne(device);
        // The sweep may have won the race. Trust the persisted tenant-scoped
        // record, not which caller wrote it.
        device = (await this.devices.findById(deviceId, tenantId)) ?? undefined;
        if (!device) return { deviceId, outcome: "missing" };
        if (!device.traccarDeviceId) {
          return { deviceId, outcome: "refused", reason: "Traccar registration did not complete. Retry device verification." };
        }
      }
      // Allocation can move stock to a different tenant before Tracking refreshes
      // its IMEI cache. Publish the current owner before waiting for telemetry.
      if (this.identities) await emitDeviceIdentity(this.identities, device, "updated");
      if (alreadyVerifying(device) && (!needsRegistration || device.verificationStatus === "verified")) {
        return { deviceId, outcome: "skipped" };
      }
      // A previous window without a Traccar record could not receive telemetry.
      // Open a fresh window only after registration is confirmed.
      await this.startVerification.execute({ tenantId, deviceId });
      return { deviceId, outcome: "started" };
    } catch (error) {
      if (error instanceof FleetRuleError) return { deviceId, outcome: "refused", reason: error.message };
      throw error;
    }
  }

  private async vehicleFor(tenantId: string, vehicle: OnboardedVehicle): Promise<string> {
    const existing = await this.vehicles.findByPlateNumber(vehicle.registrationNumber, tenantId);
    if (existing) return existing.id;
    const chassis = vehicle.chassisNumber?.trim();
    const created = await this.createVehicle.execute({
      tenantId,
      registrationNumber: vehicle.registrationNumber,
      make: vehicle.make?.trim() || undefined,
      model: vehicle.model,
      year: fleetYear(vehicle.year),
      type: vehicleType(vehicle.vehicleType),
      vin: chassis && VIN.test(chassis) ? chassis : undefined,
    });
    return created.id;
  }
}
