import { Inject, Injectable, Optional } from "@nestjs/common";
import { Alert, type AlertSeverity } from "../domain/alert.entity";
import { ALERT_REPOSITORY, type AlertRepository } from "../domain/alert.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "../../vehicles/domain/repositories/vehicle.repository";

export type TriggerAlertCommand = {
  id: string;
  tenantId: string;
  type: string;
  severity: AlertSeverity;
  vehicleId?: string;
  /** Who was driving; when absent, the driver assigned to the vehicle now is recorded. */
  driverId?: string;
  jobId?: string;
  details?: Record<string, unknown>;
};

@Injectable()
export class TriggerAlertUseCase {
  constructor(
    @Inject(ALERT_REPOSITORY) private readonly repo: AlertRepository,
    @Optional() @Inject(VEHICLE_REPOSITORY) private readonly vehicles?: VehicleRepository,
  ) {}

  async execute(cmd: TriggerAlertCommand): Promise<Alert> {
    // A redelivered event must not reopen an alert someone already handled.
    const existing = await this.repo.findById(cmd.tenantId, cmd.id);
    if (existing) return existing;

    const alert = Alert.create({
      id: cmd.id,
      tenantId: cmd.tenantId,
      type: cmd.type,
      severity: cmd.severity,
      status: "open",
      vehicleId: cmd.vehicleId ?? null,
      driverId: cmd.driverId ?? (await this.driverOnVehicle(cmd.tenantId, cmd.vehicleId)),
      jobId: cmd.jobId ?? null,
      details: cmd.details ?? {},
      triggeredAt: new Date(),
      acknowledgedAt: null,
      resolvedAt: null,
      escalatedAt: null,
      acknowledgedBy: null,
      resolvedBy: null,
    });
    await this.repo.save(alert);
    return alert;
  }

  private async driverOnVehicle(tenantId: string, vehicleId: string | undefined): Promise<string | null> {
    if (!vehicleId || !this.vehicles) return null;
    const vehicle = await this.vehicles.findById(vehicleId, tenantId);
    return vehicle?.assignedDriverId ?? null;
  }
}
