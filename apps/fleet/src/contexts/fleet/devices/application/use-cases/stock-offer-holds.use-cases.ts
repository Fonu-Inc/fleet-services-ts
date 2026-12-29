import { Inject, Injectable } from "@nestjs/common";
import { SYSTEM_TENANT_ID } from "@shared/identity";
import { deviceStatusFromLifecycle } from "@shared/devices";
import { DEVICE_REPOSITORY, type DeviceRepository } from "../../domain/repositories/device.repository";
import { UNHEALTHY_LIFECYCLE, claimFromStock } from "../../domain/platform-stock";

/** Platform stock reserved for auth's stock offers: held, released, or moved to the paying tenant. */
@Injectable()
export class StockOfferHoldUseCases {
  constructor(@Inject(DEVICE_REPOSITORY) private readonly devices: DeviceRepository) {}

  /** Holds up to `quantity` free units of the model, oldest first, from `imeis` when given; a short stock holds what exists. */
  async hold(manufacturer: string, model: string, quantity: number, imeis?: string[]): Promise<string[]> {
    if (quantity < 1) return [];
    const stock = await this.devices.findHealthyStock({ manufacturer, model, imeis, limit: imeis ? undefined : quantity * 2 + 10 });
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

  /** Takes unfitted, unheld units back from a tenant into platform stock. A unit already back counts as returned. */
  async returnUnits(tenantId: string, deviceIds: string[]): Promise<string[]> {
    if (tenantId === SYSTEM_TENANT_ID) return [];
    const already = (await this.devices.findByIds(SYSTEM_TENANT_ID, deviceIds)).map((device) => device.id);
    const returned = await Promise.all((await this.devices.findByIds(tenantId, deviceIds)).map(async (device) => {
      if (device.vehicleId || device.holdCause || device.lifecycleStatus !== "assignable") return null;
      const back = device.update({
        tenantId: SYSTEM_TENANT_ID, lifecycleStatus: "assignable", status: deviceStatusFromLifecycle("assignable"), assignedAt: null, vehicleId: null, holdCause: null,
      });
      return (await this.devices.claimStockDevice(device, back)) ? device.id : null;
    }));
    return [...already, ...returned.filter((id): id is string => id !== null)];
  }
}
