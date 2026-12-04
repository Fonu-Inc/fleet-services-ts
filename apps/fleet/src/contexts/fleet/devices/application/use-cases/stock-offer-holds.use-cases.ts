import { Inject, Injectable } from "@nestjs/common";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../domain/repositories/device.repository";
import { catalogKey } from "../../domain/platform-stock-import";
import { UNHEALTHY_LIFECYCLE, claimFromStock, orderPlatformStock } from "../../domain/platform-stock";

/** Platform stock reserved for auth's stock offers: held, released, or moved to the paying tenant. */
@Injectable()
export class StockOfferHoldUseCases {
  constructor(@Inject(DEVICE_REPOSITORY) private readonly devices: DeviceRepository) {}

  /** Holds up to `quantity` free units of the model, oldest first, from `imeis` when given; a short stock holds what exists. */
  async hold(manufacturer: string, model: string, quantity: number, imeis?: string[]): Promise<string[]> {
    const key = catalogKey(manufacturer, model);
    const allowed = imeis && new Set(imeis);
    const stock = orderPlatformStock(await this.devices.findAll({ tenantId: SYSTEM_TENANT_ID, assigned: false }))
      .filter((device) => catalogKey(device.manufacturer, device.model) === key && (!allowed || allowed.has(device.imei)));
    return claimFromStock(stock, quantity, (device) =>
      this.devices.saveStockOfferHold(device, device.update({ holdCause: "stock_offer" })));
  }

  /** Clears stock-offer holds; ids not held for an offer are left alone, so a repeat call releases nothing. */
  async release(deviceIds: string[]): Promise<number> {
    const held = (await this.devices.findByIds(SYSTEM_TENANT_ID, deviceIds)).filter((device) => device.holdCause === "stock_offer");
    const released = await Promise.all(held.map((device) => this.devices.saveStockOfferHold(device, device.update({ holdCause: null }))));
    return released.filter(Boolean).length;
  }

  /** Moves held units to the paying tenant. A unit already there counts as moved, so a retried transfer is safe. */
  async transfer(tenantId: string, deviceIds: string[]): Promise<string[]> {
    const already = (await this.devices.findByIds(tenantId, deviceIds)).map((device) => device.id);
    const now = new Date().toISOString();
    const moved = await Promise.all((await this.devices.findByIds(SYSTEM_TENANT_ID, deviceIds)).map(async (device) => {
      if (device.holdCause !== "stock_offer" || device.vehicleId || UNHEALTHY_LIFECYCLE.includes(device.lifecycleStatus)) return null;
      const next = device.update({
        tenantId, lifecycleStatus: "assignable", status: "assigned", assignedAt: now, vehicleId: null, holdCause: null,
      });
      return (await this.devices.claimStockDevice(device, next)) ? device.id : null;
    }));
    return [...already, ...moved.filter((id): id is string => id !== null)];
  }
}
