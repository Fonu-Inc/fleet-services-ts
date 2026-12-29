import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { errorMessage } from '@shared/errors';
import { FleetSyncRetries } from '@auth/fleet-sync/infrastructure/fleet-sync-retries';
import { TenantNotificationPublisher } from '../../../tenant-notification.publisher';
import { DeviceOrderRepository, type DeviceOrderRow } from '../infrastructure/device-order.repository';
import { DeviceOrderService } from './device-order.service';

/**
 * After an allocation commits: the units move to the customer, fleet records a request ready for
 * installation, and each partner whose units were picked is told which ones. A crash in between is
 * picked up by the worker, since `handed_over_at` is set only once all of it went out.
 */
@Injectable()
export class DeviceOrderFulfilment {
  private readonly logger = new Logger(DeviceOrderFulfilment.name);

  constructor(
    @Inject(DeviceOrderRepository) private readonly orders: DeviceOrderRepository,
    @Inject(DeviceOrderService) service: DeviceOrderService,
    @Inject(FleetSyncRetries) private readonly fleet: FleetSyncRetries,
    @Optional() @Inject(TenantNotificationPublisher) private readonly notices?: TenantNotificationPublisher,
  ) {
    service.onAllocated((order) => this.handOver(order).catch((e: unknown) => this.logger.warn(`device_order_handover_failed:${order.id}:${errorMessage(e)}`)));
    service.onChoosing((order) => this.tellSoldOut(order).catch((e: unknown) => this.logger.warn(`device_order_sold_out_notice_failed:${order.id}:${errorMessage(e)}`)));
  }

  /** Sign-up orders are told through the sign-up's own shortfall email. */
  private async tellSoldOut(order: DeviceOrderRow) {
    if (!order.tenant_id || !this.notices) return;
    await this.notices.notify({
      tenantId: order.tenant_id, notificationType: 'device_order_choose_again', channel: 'email', recipient: order.email,
      content: `Choose your trackers again for order ${order.id}\n\nYour payment went through, but the ${order.quantity} ${order.manufacturer} ${order.model} `
        + 'sold out before it arrived. Your payment stays on the order. Pick any model in stock for the same number of trackers, '
        + 'with nothing more to pay, or wait for this model to come back.',
    });
  }

  /** Sign-up orders have no tenant yet; their handover waits for the account to exist. */
  async handOver(order: DeviceOrderRow) {
    if (!order.tenant_id) return;
    const units = await this.orders.units([order.id]);
    await this.fleet.run({ kind: 'transfer-units', tenantId: order.tenant_id, deviceIds: units.map((u) => u.device_id), orderId: order.id });
    await this.fleet.run({
      kind: 'paid-order', requestId: order.id,
      order: {
        tenantId: order.tenant_id, organisationName: order.organisation, requestingEmail: order.email, manufacturer: order.manufacturer,
        model: order.model, quantity: order.quantity, pickupLocationId: order.pickup_location_id, state: order.place_state,
        note: `Paid device order ${order.id}`,
      },
    });
    await this.tellPartners(order, units.filter((u) => u.partner_id).map((u) => ({ partnerId: u.partner_id!, imei: u.imei })));
    await (await this.orders.em()).execute('update device_orders set handed_over_at = now() where id = ? and handed_over_at is null', [order.id]);
  }

  private async tellPartners(order: DeviceOrderRow, units: { partnerId: string; imei: string }[]) {
    const byPartner = new Map<string, string[]>();
    for (const u of units) byPartner.set(u.partnerId, [...(byPartner.get(u.partnerId) ?? []), u.imei]);
    if (!byPartner.size || !this.notices) return;
    const em = await this.orders.em();
    const partners = await em.execute<{ id: string; email: string }[]>(
      `select id::text id, email from device_partners where id::text in (${[...byPartner.keys()].map(() => '?').join(',')})`, [...byPartner.keys()]);
    for (const p of partners) {
      const imeis = byPartner.get(p.id)!;
      await this.notices.notify({
        tenantId: SYSTEM_TENANT_ID, notificationType: 'device_order_allocated', channel: 'email', recipient: p.email,
        content: `${imeis.length} of your units were sold in order ${order.id}\n\n`
          + `${order.organisation} paid for ${order.quantity} ${order.manufacturer} ${order.model}. These units from your stock go to them:\n`
          + `${imeis.map((i) => `- ${i}`).join('\n')}\n\nYou can swap any of them for another free unit of the same model until the installer sets out.`,
      });
    }
  }

  /** Allocated orders whose handover did not finish, such as after a restart. */
  async handOverDue() {
    const rows = await (await this.orders.em()).execute<DeviceOrderRow[]>(
      `select * from device_orders where state = 'allocated' and handed_over_at is null and tenant_id is not null
         and allocated_at < now() - interval '2 minutes' order by allocated_at limit 50`);
    for (const order of rows) {
      await this.handOver(order).catch((e: unknown) => this.logger.warn(`device_order_handover_failed:${order.id}:${errorMessage(e)}`));
    }
  }
}
