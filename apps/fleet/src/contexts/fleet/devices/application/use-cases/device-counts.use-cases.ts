import { Inject, Injectable } from "@nestjs/common";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../domain/repositories/device.repository";
import { UNHEALTHY_LIFECYCLE, isHealthyStock } from "../../domain/platform-stock";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Counts auth's onboarding checks against, so it never reads device rows itself. */
@Injectable()
export class DeviceCountsUseCases {
  constructor(@Inject(DEVICE_REPOSITORY) private readonly devices: DeviceRepository) {}

  /** Free platform units, optionally of one model. Either half of the model may be omitted. */
  async freePlatformStock(manufacturer?: string, model?: string): Promise<number> {
    const stock = await this.devices.findAll({ tenantId: SYSTEM_TENANT_ID, assigned: false });
    return stock.filter((device) => isHealthyStock(device)
      && (!manufacturer || same(device.manufacturer, manufacturer))
      && (!model || same(device.model, model))).length;
  }

  /** `usable`: not held and still in service. `held`: everything not decommissioned. */
  async tenantCounts(tenantId: string): Promise<{ usable: number; held: number }> {
    const devices = await this.devices.findAll({ tenantId });
    return {
      usable: devices.filter((device) => !device.holdCause && !UNHEALTHY_LIFECYCLE.includes(device.lifecycleStatus)).length,
      held: devices.filter((device) => device.lifecycleStatus !== "decommissioned").length,
    };
  }
}
