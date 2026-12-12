import { Inject, Injectable } from "@nestjs/common";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../domain/repositories/device.repository";

/** Counts auth's onboarding checks against, so it never reads device rows itself. */
@Injectable()
export class DeviceCountsUseCases {
  constructor(@Inject(DEVICE_REPOSITORY) private readonly devices: DeviceRepository) {}

  /** Free platform units, optionally of one model. Either half of the model may be omitted. */
  freePlatformStock(manufacturer?: string, model?: string): Promise<number> {
    return this.devices.countHealthyStock({ manufacturer, model });
  }

  /** `usable`: not held and still in service. `held`: everything not decommissioned. */
  tenantCounts(tenantId: string): Promise<{ usable: number; held: number }> {
    return this.devices.countTenantDevices(tenantId);
  }
}
