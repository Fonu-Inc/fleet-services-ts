import { Inject, Injectable } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { FleetSyncRetries } from '@auth/fleet-sync/infrastructure/fleet-sync-retries';
import { freePlatformStockSql } from '@auth/device-stock/infrastructure/persistence/free-platform-stock.sql';
import { DeviceOrderError } from '../domain/device-order-errors';
import { DeviceOrderRepository, FREE_UNITS, type DeviceOrderRow, type OrderTx, type OrderUnit } from '../infrastructure/device-order.repository';
import { DeviceOrderService } from './device-order.service';

export type SwapInput = { orderId: string; deviceId: string; replacementDeviceId: unknown; reason?: unknown };

/**
 * A partner swaps a unit picked from its stock for another free unit of its own of the same model,
 * until installation starts. The quantity never changes, the old unit goes back to stock, and every swap is logged.
 */
@Injectable()
export class DeviceOrderSwaps {
  constructor(
    @Inject(DeviceOrderRepository) private readonly orders: DeviceOrderRepository,
    @Inject(DeviceOrderService) private readonly service: DeviceOrderService,
    @Inject(FleetSyncRetries) private readonly fleet: FleetSyncRetries,
  ) {}

  /** Orders holding this partner's units, with only those units: allocated ones by default, or paid ones still waiting for units. */
  async list(partnerId: string, state: unknown = 'allocated', only?: string) {
    const wanted = state === 'paid' ? ['paid', 'paid_late'] : ['allocated'];
    const em = await this.orders.em();
    const rows = await em.execute<DeviceOrderRow[]>(
      `select o.* from device_orders o where o.state in (${wanted.map(() => '?').join(',')}) and (?::text is null or o.id = ?)
         and (o.state <> 'allocated' or exists (select 1 from device_order_units u where u.order_id = o.id and u.partner_id = ? and u.removed_at is null))
       order by coalesce(o.allocated_at, o.paid_at) desc, o.id limit 200`, [...wanted, only ?? null, only ?? null, partnerId]);
    if (!rows.length) return { orders: [] };
    const mine = new Set((await this.orders.units(rows.map((r) => r.id))).filter((u) => u.partner_id === partnerId).map((u) => u.device_id));
    const views = await this.service.present(rows);
    return {
      orders: views.map((v) => ({
        id: v.id, state: v.state, customer: { name: rows.find((r) => r.id === v.id)!.organisation },
        manufacturer: v.manufacturer, model: v.model, quantity: v.quantity, pickup: v.pickup, paidAt: v.paidAt, allocatedAt: v.allocatedAt,
        units: v.units.filter((u) => mine.has(u.deviceId)).map((u) => ({ ...u, swappable: v.state === 'allocated' && !u.installationStarted })),
      })),
    };
  }

  /** This partner's free units of the same model that could replace the given one, oldest first. */
  async replacements(partnerId: string, orderId: string, deviceId: string) {
    const order = await this.orders.find(orderId);
    if (!order) throw notFound();
    await this.ownUnit(await this.orders.em(), orderId, deviceId, partnerId);
    const units = await (await this.orders.em()).execute<{ id: string; imei: string; created_at: Date }[]>(
      `select f.id, f.imei, f.created_at from (${FREE_UNITS}) f where f.partner_id = ? order by f.created_at, f.imei limit 200`,
      [SYSTEM_TENANT_ID, order.manufacturer, order.model, partnerId]);
    return { units: units.map((u) => ({ deviceId: u.id, imei: u.imei, addedAt: u.created_at })) };
  }

  async swap(partnerId: string, actorId: string, input: SwapInput) {
    const replacementId = typeof input.replacementDeviceId === 'string' ? input.replacementDeviceId.trim() : '';
    if (!replacementId) throw new DeviceOrderError('INVALID_REPLACEMENT', 'Pick the unit to use instead.');
    if (replacementId === input.deviceId) throw new DeviceOrderError('INVALID_REPLACEMENT', 'Pick a different unit.');
    const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) || null : null;
    const peek = await this.orders.find(input.orderId);
    if (!peek) throw notFound();
    const moved = await this.orders.transaction(async (tx) => {
      await this.orders.lockModel(tx, peek.manufacturer, peek.model);
      const order = (await this.orders.lockOrder(tx, input.orderId))!;
      const unit = await this.ownUnit(tx, order.id, input.deviceId, partnerId);
      if (unit.removed_at) throw new DeviceOrderError('UNIT_ALREADY_SWAPPED', 'This unit was already swapped out of the order.');
      if (order.state !== 'allocated') throw notFound();
      if ((await this.service.startedUnits([unit.device_id], tx)).size) throw started();
      const [old] = await tx.execute<{ tenant_id: string; vehicle_id: string | null; hold_cause: string | null }[]>(
        'select tenant_id, vehicle_id, hold_cause from fleet_devices where id = ? for update', [unit.device_id]);
      if (!old || old.vehicle_id) throw started();
      const withCustomer = old.tenant_id === order.tenant_id && old.hold_cause === null;
      if (!withCustomer && !(old.tenant_id === SYSTEM_TENANT_ID && old.hold_cause === 'stock_offer')) {
        throw new DeviceOrderError('INVALID_REPLACEMENT', 'This unit can no longer be swapped.');
      }
      const [fresh] = await tx.execute<{ id: string; imei: string }[]>(
        `with picked as (select f.id from (${FREE_UNITS}) f where f.id = ? and f.partner_id = ?)
         update fleet_devices d set hold_cause = 'stock_offer', held_at = now(), hold_reason = ?, updated_at = now()
         from picked where d.id = picked.id and ${freePlatformStockSql('d')} returning d.id, d.imei`,
        [SYSTEM_TENANT_ID, order.manufacturer, order.model, replacementId, partnerId, `device order ${order.id}`, SYSTEM_TENANT_ID]);
      if (!fresh) {
        const [own] = await tx.execute<{ id: string }[]>(`select d.id from fleet_devices d
            join device_partner_restocks r on r.imei = d.imei and r.status = 'approved' and r.partner_id::text = ?
          where d.id = ? and lower(trim(d.manufacturer)) = lower(?) and lower(trim(d.model)) = lower(?)`,
        [partnerId, replacementId, order.manufacturer, order.model]);
        if (!own) throw new DeviceOrderError('INVALID_REPLACEMENT', 'That is not one of your units of this model.');
        throw new DeviceOrderError('REPLACEMENT_UNAVAILABLE', 'That unit was just taken. Pick another one.');
      }
      if (!withCustomer) {
        await tx.execute(`update fleet_devices set hold_cause = null, held_at = null, hold_reason = null, updated_at = now()
          where id = ? and tenant_id = ? and hold_cause = 'stock_offer'`, [unit.device_id, SYSTEM_TENANT_ID]);
      }
      await tx.execute('update device_order_units set removed_at = now() where order_id = ? and device_id = ?', [order.id, unit.device_id]);
      await tx.execute(`insert into device_order_units(order_id, device_id, imei, partner_id) values (?,?,?,?)
        on conflict (order_id, device_id) do update set removed_at = null, added_at = now()`, [order.id, fresh.id, fresh.imei, partnerId]);
      await tx.execute(`update installation_device_assignments a set fleet_device_id = ? from installation_orders o
        where a.order_id = o.id and a.fleet_device_id = ? and o.status not in ('completed','cancelled')`, [fresh.id, unit.device_id]);
      await tx.execute(`insert into device_order_swaps(order_id, old_device_id, old_imei, new_device_id, new_imei, partner_id, swapped_by, reason)
        values (?,?,?,?,?,?,?,?)`, [order.id, unit.device_id, unit.imei, fresh.id, fresh.imei, partnerId, actorId, reason]);
      return { order, oldId: unit.device_id, newId: fresh.id, oldImei: unit.imei, newImei: fresh.imei, withCustomer };
    });
    // The new unit always follows the customer: a handover running at the same time may have read the old list.
    if (moved.order.tenant_id) {
      if (moved.withCustomer) await this.fleet.run({ kind: 'return-units', tenantId: moved.order.tenant_id, deviceIds: [moved.oldId] });
      await this.fleet.run({ kind: 'transfer-units', tenantId: moved.order.tenant_id, deviceIds: [moved.newId], orderId: moved.order.id });
    }
    return { order: (await this.list(partnerId, 'allocated', moved.order.id)).orders[0] ?? null, swap: { oldImei: moved.oldImei, newImei: moved.newImei } };
  }

  async swaps(orderId: string) {
    return (await this.orders.em()).execute<{ old_imei: string; new_imei: string; reason: string | null; at: Date }[]>(
      'select old_imei, new_imei, reason, at from device_order_swaps where order_id = ? order by id', [orderId]);
  }

  private async ownUnit(tx: Pick<OrderTx, 'execute'>, orderId: string, deviceId: string, partnerId: string): Promise<OrderUnit> {
    const [unit] = await tx.execute<OrderUnit[]>(
      'select * from device_order_units where order_id = ? and device_id = ? and partner_id = ?', [orderId, deviceId, partnerId]);
    if (!unit) throw notFound();
    return unit;
  }
}

const notFound = () => new DeviceOrderError('ORDER_NOT_FOUND', 'Order not found.');
const started = () => new DeviceOrderError('INSTALLATION_STARTED', 'Installation has started on this unit, so it can no longer be swapped.');
