import { Inject, Injectable, Optional } from '@nestjs/common';
import { normalizePlate } from '@auth/kyc';
import {
  VEHICLE_CHECK_REPOSITORY,
  checksExpiry,
  type VehicleCheckRepository,
} from '@auth/onboarding/domain/onboarding-vehicle-check';
import { FleetFactsService } from '../../../../fleet-facts.service';
import {
  FleetDeviceRefusedError,
  FleetUnavailableError,
} from '@auth/installation/domain/installation-job.errors';
import type {
  InstallationFleet,
  InstalledUnit,
  SetupRequestStep,
  VerificationStart,
} from '@auth/installation/domain/ports/installation-fleet.port';

@Injectable()
export class FleetInstallationAdapter implements InstallationFleet {
  constructor(
    @Inject(FleetFactsService) private readonly fleet: FleetFactsService,
    @Optional() @Inject(VEHICLE_CHECK_REPOSITORY) private readonly checks?: Pick<VehicleCheckRepository, 'latestPassedWithExpiry'>,
  ) {}

  async beginVerification(tenantId: string, deviceIds: string[], reconcile = false): Promise<VerificationStart[] | null> {
    const items = await this.fleet.beginDeviceVerification(tenantId, deviceIds, reconcile);
    if (!items) return null;
    return items.map((item) => ({
      deviceId: String(item.deviceId ?? ''),
      outcome: item.outcome as VerificationStart['outcome'],
      reason: typeof item.reason === 'string' ? item.reason : undefined,
    }));
  }

  async handOver(tenantId: string, unit: InstalledUnit): Promise<void> {
    const { vehicle } = unit;
    const answer = await this.fleet.handOverInstalledUnit(tenantId, {
      deviceId: unit.deviceId,
      vehicle: {
        registrationNumber: vehicle.registrationNumber,
        vehicleType: vehicle.vehicleType,
        make: vehicle.make,
        model: vehicle.model,
        year: vehicle.year,
        chassisNumber: vehicle.chassisNumber,
        papers: await this.papers(vehicle),
      },
    });
    if (answer.ok) return;
    if (answer.status >= 500) throw new FleetUnavailableError();
    throw new FleetDeviceRefusedError(answer.message);
  }

  /** Papers read for a different plate are left behind. */
  private async papers(vehicle: InstalledUnit['vehicle']) {
    if (!this.checks) return [];
    const plate = normalizePlate(vehicle.registrationNumber);
    const passed = await this.checks.latestPassedWithExpiry(vehicle.id);
    return passed
      .filter((check) => checksExpiry(check.documentType) && check.licenceExpiry && check.registrationNumber === plate)
      .map((check) => ({ documentType: check.documentType, expiryDate: check.licenceExpiry! }));
  }

  async advanceSetupRequest(tenantId: string, requestId: string, step: SetupRequestStep, note: string): Promise<void> {
    const answer = await this.fleet.changeSetupRequest(tenantId, requestId, step, { note });
    if (answer.ok) return;
    if (answer.status >= 500) throw new FleetUnavailableError();
    throw new FleetDeviceRefusedError(answer.message);
  }
}
