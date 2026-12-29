import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { freePlatformStockSql } from '@auth/device-stock/infrastructure/persistence/free-platform-stock.sql';
import { canMove, IllegalOrderMoveError, PAYMENT_WINDOW_MINUTES, RESERVATION_MINUTES, type DeviceOrderState } from '../domain/device-order-state';
import type { Demand, SupplierStock } from '../domain/stock-feasibility';

type Orm = Awaited<ReturnType<typeof getAuthOrm>>;
export type OrderTx = ReturnType<Orm['em']['fork']>;

export type DeviceOrderRow = {
  id: string; tenant_id: string | null; application_id: string | null; catalog_id: string;
  manufacturer: string; model: string; quantity: number; pickup_location_id: string | null; place_state: string | null;
  email: string; organisation: string; state: DeviceOrderState; amount_kobo: string; provider: string | null;
  authorization_url: string | null; reserved_at: Date; paid_kobo: string | null; paid_at: Date | null;
  allocated_at: Date | null; refund_kobo: string | null; refunded_at: Date | null; created_at: Date;
  payment_reference?: string | null; handed_over_at?: Date | null;
  transfer_failed_at?: Date | null; transfer_problem?: string | null; missing_quantity?: number | null;
};
export type OrderUnit = { order_id: string; device_id: string; imei: string; partner_id: string | null; added_at: Date; removed_at: Date | null };
export type NewOrder = Pick<DeviceOrderRow, 'id' | 'tenant_id' | 'application_id' | 'catalog_id' | 'manufacturer' | 'model'
  | 'quantity' | 'pickup_location_id' | 'place_state' | 'email' | 'organisation'> & { amount_kobo: number };

export class StaleOrderError extends Error {
  constructor(readonly id: string, readonly expected: DeviceOrderState) { super(`Order ${id} is no longer ${expected}.`); }
}

/** A reserved order holds stock for 15 minutes, a paying one for an hour from its reservation, a paid one until allocated. */
export const LIVE_RESERVATION = (o = 'o') => `(${o}.state in ('paid','paid_late')
  or (${o}.state = 'reserved' and ${o}.reserved_at > now() - interval '${RESERVATION_MINUTES} minutes')
  or (${o}.state = 'paying' and ${o}.reserved_at > now() - interval '${PAYMENT_WINDOW_MINUTES} minutes'))`;

const READY_PARTNERS = `select p.id, array_agg(distinct lower(trim(a))) filter (where a is not null) states
  from device_partners p
  join installers i on i.partner_id = p.id and i.status = 'active'
  join kyc_records ik on ik.subject_type = 'installer' and ik.subject_id = i.id::text and ik.status = 'verified'
  left join lateral unnest(i.service_areas) a on true
  where p.status = 'active'
    and exists(select 1 from kyc_records k where k.subject_type = 'partner' and k.subject_id = p.id::text and k.status = 'verified')
    and exists(select 1 from device_partner_models m where m.partner_id = p.id and m.status = 'approved'
      and lower(m.manufacturer) = lower(?) and lower(m.model) = lower(?))
  group by p.id`;

export const FREE_UNITS = `select d.id, d.imei, d.created_at, r.partner_id from fleet_devices d
  left join device_partner_restocks r on r.imei = d.imei and r.status = 'approved'
  where ${freePlatformStockSql('d')} and lower(trim(d.manufacturer)) = lower(?) and lower(trim(d.model)) = lower(?)`;

@Injectable()
export class DeviceOrderRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}

  get enabled() { return this.config.persistence.backend === 'mikro-orm'; }

  async em() {
    if (!this.enabled) throw new ServiceUnavailableException('Persistent inventory is not configured');
    return (await getAuthOrm(this.config.db)).em.fork();
  }

  async transaction<T>(fn: (tx: OrderTx) => Promise<T>): Promise<T> {
    return (await this.em()).transactional(fn);
  }

  /**
   * Serialises everything that reserves or takes units of one model. Units are taken only
   * while this is held, and it is released at commit, never kept across a payment.
   */
  async lockModel(tx: OrderTx, manufacturer: string, model: string) {
    await tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [modelLockKey(manufacturer, model)]);
  }

  async lockOrder(tx: OrderTx, id: string): Promise<DeviceOrderRow | null> {
    const [row] = await tx.execute<DeviceOrderRow[]>('select * from device_orders where id = ? for update', [id]);
    return row ?? null;
  }

  async find(id: string, tx?: OrderTx): Promise<DeviceOrderRow | null> {
    const [row] = await (tx ?? await this.em()).execute<DeviceOrderRow[]>('select * from device_orders where id = ?', [id]);
    return row ?? null;
  }

  async forOwner(owner: { tenantId?: string; applicationId?: string }, states?: DeviceOrderState[]) {
    const column = owner.tenantId ? 'tenant_id' : 'application_id';
    const params: unknown[] = [owner.tenantId ?? owner.applicationId];
    let sql = `select * from device_orders where ${column} = ?`;
    if (states?.length) { sql += ` and state in (${states.map(() => '?').join(',')})`; params.push(...states); }
    return (await this.em()).execute<DeviceOrderRow[]>(`${sql} order by created_at desc, id desc limit 200`, params);
  }

  async openFor(tx: OrderTx, owner: string, catalogId: string): Promise<DeviceOrderRow | null> {
    const [row] = await tx.execute<DeviceOrderRow[]>(`select * from device_orders o where coalesce(o.tenant_id, o.application_id) = ?
      and o.catalog_id = ? and ${LIVE_RESERVATION()} and o.state in ('reserved','paying')`, [owner, catalogId]);
    return row ?? null;
  }

  async insert(tx: OrderTx, order: NewOrder, paymentReference: string | null = null) {
    await this.reason(tx, 'customer reserved stock and started payment');
    await tx.execute(`insert into device_orders(id, tenant_id, application_id, catalog_id, manufacturer, model, quantity,
        pickup_location_id, place_state, email, organisation, state, amount_kobo, payment_reference)
      values (?,?,?,?,?,?,?,?,?,?,?,'reserved',?,?)`,
    [order.id, order.tenant_id, order.application_id, order.catalog_id, order.manufacturer, order.model, order.quantity,
      order.pickup_location_id, order.place_state, order.email, order.organisation, order.amount_kobo, paymentReference]);
  }

  /** A paid order for a model ends its owner's wait for that model. */
  async leaveWaitlist(tx: OrderTx, order: Pick<DeviceOrderRow, 'tenant_id' | 'application_id' | 'catalog_id'>) {
    await tx.execute(`update device_order_waitlist set left_at = now() where catalog_id = ? and left_at is null
      and (application_id = ? or (? is null and tenant_id = ? and application_id is null))`,
    [order.catalog_id, order.application_id, order.application_id, order.tenant_id]);
  }

  /** The one place an order changes state. The caller holds the row lock; the trigger refuses anything this misses. */
  async move(tx: OrderTx, order: DeviceOrderRow, to: DeviceOrderState, reason: string, set: Record<string, unknown> = {}) {
    if (!canMove(order.state, to)) throw new IllegalOrderMoveError(order.state, to);
    await this.reason(tx, reason);
    const columns = Object.keys(set);
    const rows = await tx.execute<{ id: string }[]>(
      `update device_orders set state = ?${columns.map((c) => `, ${c} = ?`).join('')} where id = ? and state = ? returning id`,
      [to, ...columns.map((c) => set[c]), order.id, order.state]);
    if (!rows.length) throw new StaleOrderError(order.id, order.state);
    order.state = to;
    Object.assign(order, set);
  }

  async update(tx: OrderTx, id: string, set: Record<string, unknown>) {
    const columns = Object.keys(set);
    if (!columns.length) return;
    await tx.execute(`update device_orders set ${columns.map((c) => `${c} = ?`).join(', ')} where id = ?`, [...columns.map((c) => set[c]), id]);
  }

  private async reason(tx: OrderTx, reason: string) {
    await tx.execute(`select set_config('device_order.reason', ?, true)`, [reason]);
  }

  async transitions(id: string) {
    return (await this.em()).execute<{ from_state: string | null; to_state: string; reason: string; at: Date }[]>(
      'select from_state, to_state, reason, at from device_order_transitions where order_id = ? order by id', [id]);
  }

  /** Free units of the model by ready supplier: partner units only when the partner and an installer are verified. */
  async suppliers(tx: OrderTx, manufacturer: string, model: string): Promise<SupplierStock[]> {
    const rows = await tx.execute<{ partner_id: string | null; free: string; states: string[] | null }[]>(
      `with ready as (${READY_PARTNERS}), free as (${FREE_UNITS})
       select f.partner_id, count(*) free, r.states from free f left join ready r on r.id = f.partner_id
       where f.partner_id is null or r.id is not null
       group by f.partner_id, r.states
       order by count(*) desc, f.partner_id nulls last`,
      [manufacturer, model, SYSTEM_TENANT_ID, manufacturer, model]);
    return rows.map((r) => ({ partnerId: r.partner_id, free: Number(r.free), states: r.partner_id ? (r.states ?? []) : null }))
      .sort((a, b) => Number(a.partnerId === null) - Number(b.partnerId === null));
  }

  /** Quantities other live orders of the model still hold, by pickup state. */
  async heldDemands(tx: OrderTx, catalogId: string, exceptId?: string, exceptApplicationId?: string): Promise<Demand[]> {
    const rows = await tx.execute<{ place_state: string | null; quantity: number }[]>(
      `select place_state, quantity from device_orders o where catalog_id = ? and ${LIVE_RESERVATION()} and id <> ?
         and (o.application_id is null or o.application_id <> ?)`,
      [catalogId, exceptId ?? '', exceptApplicationId ?? '']);
    return rows.map((r) => ({ place: r.place_state, quantity: Number(r.quantity) }));
  }

  /** Takes the supplier's oldest free units for an order; fewer than asked means a unit went between read and write. */
  async takeUnits(tx: OrderTx, order: DeviceOrderRow, partnerId: string | null, count: number) {
    const units = await this.takeFree(tx, order.manufacturer, order.model, partnerId, count, `device order ${order.id}`);
    for (const u of units) {
      await tx.execute('insert into device_order_units(order_id, device_id, imei, partner_id) values (?,?,?,?)', [order.id, u.id, u.imei, partnerId]);
    }
    return units;
  }

  /** The supplier's oldest free units of the model, moved to stock-offer hold. */
  async takeFree(tx: OrderTx, manufacturer: string, model: string, partnerId: string | null, count: number, reason: string) {
    if (count < 1) return [];
    return tx.execute<{ id: string; imei: string }[]>(
      `with picked as (select f.id, f.imei from (${FREE_UNITS}) f where f.partner_id is not distinct from ?
         order by f.created_at, f.imei limit ?),
       taken as (update fleet_devices d set hold_cause = 'stock_offer', held_at = now(), hold_reason = ?, updated_at = now()
         from picked where d.id = picked.id and ${freePlatformStockSql('d')} returning d.id, d.imei)
       select id, imei from taken`,
      [SYSTEM_TENANT_ID, manufacturer, model, partnerId, count, reason, SYSTEM_TENANT_ID]);
  }

  async units(orderIds: string[], tx?: OrderTx): Promise<OrderUnit[]> {
    if (!orderIds.length) return [];
    return (tx ?? await this.em()).execute<OrderUnit[]>(
      `select * from device_order_units where order_id in (${orderIds.map(() => '?').join(',')}) and removed_at is null order by added_at, imei`, orderIds);
  }

  /** Reserved or paying orders whose time ran out, oldest first. */
  async due(limit = 50) {
    return (await this.em()).execute<{ id: string }[]>(
      `select id from device_orders o where o.state in ('reserved','paying') and not ${LIVE_RESERVATION()} order by reserved_at limit ?`, [limit]);
  }

  /** Orders still waiting on the provider, for a status check when a callback is late. */
  async awaitingProvider(limit = 50) {
    return (await this.em()).execute<{ id: string }[]>(
      `select id from device_orders o where o.state in ('reserved','paying') and o.provider is not null and o.application_id is null and o.reserved_at < now() - interval '2 minutes'
       order by reserved_at limit ?`, [limit]);
  }

  /** Paid orders that could not be settled in the payment's own transaction. */
  async unsettled(limit = 50) {
    return (await this.em()).execute<{ id: string }[]>(
      `select id from device_orders where state in ('paid','paid_late') order by paid_at limit ?`, [limit]);
  }
}

export function modelLockKey(manufacturer: string, model: string) {
  return `device-model:${manufacturer.trim().toLowerCase()}/${model.trim().toLowerCase()}`;
}
