import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { Inject, Injectable } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { FLEET_DEVICE_COUNTS, type FleetDeviceCountsPort, type StockModel } from '../../domain/ports/fleet-device-counts.port';
import { ApplicationDeviceAllocationLedger } from '../../infrastructure/persistence/application-device-allocation.ledger';

export type DeviceInventoryAvailability = {
  /** False only in in-memory mode, where there is no shared warehouse. */
  tracked: boolean;
  availableQuantity: number;
};

/**
 * The public onboarding flow needs only a count, never device serials or the
 * wider warehouse inventory. Fleet answers from the same device lifecycle
 * state as the platform inventory screen.
 */
@Injectable()
export class OnboardingDeviceInventoryService {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(FLEET_DEVICE_COUNTS) private readonly fleet: FleetDeviceCountsPort,
    @Inject(ApplicationDeviceAllocationLedger) private readonly ledger: ApplicationDeviceAllocationLedger,
    @Inject(DeviceStockWaitlistRepository) private readonly waitlist?: DeviceStockWaitlistRepository) {}

  async availability(model?: StockModel): Promise<DeviceInventoryAvailability> {
    // In-memory mode has no shared warehouse. Do not turn local/test onboarding
    // into a fake stock-out; durable environments always perform the check.
    if (this.config.persistence.backend === 'in-memory') {
      return { tracked: false, availableQuantity: Number.MAX_SAFE_INTEGER };
    }
    return { tracked: true, availableQuantity: await this.fleet.freePlatformStock(model) };
  }

  /** Only devices already allocated to the tenant can back a new checkout. */
  async checkoutQuantity(tenantId: string | null | undefined, requested: number, applicationId?: string): Promise<number> {
    if (requested < 1) return 0;
    if (this.config.persistence.backend === 'in-memory') return requested;
    if (applicationId) {
      const reserved = await this.waitlist?.initialCount(applicationId);
      // Nothing is held before payment, so an unpaid model-specific order is priced for every unit picked.
      if (reserved != null) return reserved > 0 ? Math.min(requested, reserved) : requested;
    }
    if (!tenantId) return 0;
    const { usable } = await this.fleet.tenantCounts(tenantId);
    if (!applicationId) return Math.min(requested, usable);
    const initialBillable = await this.ledger.initialBillable(applicationId, tenantId);
    return Math.min(requested, usable, initialBillable ?? requested);
  }

  /** Devices a tenant holds that are still in service. */
  async heldBy(tenantId: string): Promise<number> {
    if (this.config.persistence.backend === 'in-memory') return 0;
    return (await this.fleet.tenantCounts(tenantId)).held;
  }
}
