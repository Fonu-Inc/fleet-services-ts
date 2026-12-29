import { Inject, Injectable } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { FleetSyncRetries } from '@auth/fleet-sync/infrastructure/fleet-sync-retries';
import { freePlatformStockSql } from '@auth/device-stock/infrastructure/persistence/free-platform-stock.sql';
import { DeviceOrderError } from '../domain/device-order-errors';
import { DeviceOrderRepository, FREE_UNITS, type DeviceOrderRow, type OrderTx, type OrderUnit } from '../infrastructure/device-order.repository';
import { DeviceOrderService } from './device-order.service';

export type SwapInput = { orderId: string; deviceId: string; replacementDeviceId: unknown; reason?: unknown };
export type SwapPair = { deviceId: string; replacementDeviceId: string };
export type PartnerOrderStatus = 'new' | 'in_progress' | 'finished' | 'transfer_failed';
export type UnitLock = 'none' | 'set_out' | 'being_fitted' | 'fitted';
export type PartnerOrderQuery = { state?: unknown; status?: unknown; page?: unknown; limit?: unknown; only?: string };

const STATUSES: PartnerOrderStatus[] = ['new', 'in_progress', 'finished', 'transfer_failed'];
const LOCK_RANK: Record<UnitLock, number> = { none: 0, set_out: 1, being_fitted: 2, fitted: 3 };
const MAX_SWAPS = 50;

type JobRow = {
  device_id: string; job_id: string; status: string; scheduled_date: Date | null; time_slot: string | null; completed_at: Date | null;
  created_at: Date; installer_name: string | null; registration: string | null; make: string | null; vehicle_model: string | null; lock: UnitLock;
};

/**
 * The installation job each unit is on. A unit locks with its whole job once the installer sets out, and stays
 * locked once fitting started or finished; a job cancelled before it started frees its units again.
 */
const JOBS_OF = (marks: string) => `select a.fleet_device_id device_id, o.id job_id, o.status, o.scheduled_date, o.time_slot, o.completed_at,
    o.created_at, i.full_name installer_name,
    coalesce(fv.registration_number, sv.v->>'registrationNumber') registration, coalesce(fv.make, sv.v->>'make') make,
    coalesce(fv.model, sv.v->>'model') vehicle_model,
    case when o.status = 'completed' or o.completed_at is not null then 'fitted'
         when o.status = 'in_progress' or o.started_at is not null then 'being_fitted'
         when o.status = 'en_route' or (o.status = 'issue_reported' and o.pre_exception_status = 'en_route') then 'set_out'
         else 'none' end lock
  from installation_device_assignments a join installation_orders o on o.id = a.order_id
  left join installers i on i.id = o.installer_id
  left join onboarding_application_vehicles fv on fv.id = a.vehicle_id
  left join lateral (select v from jsonb_array_elements(coalesce(o.stock_installation->'vehicles', '[]'::jsonb)) v where v->>'id' = a.vehicle_id) sv on true
  where a.fleet_device_id in (${marks}) and not (o.status = 'cancelled' and o.started_at is null and o.completed_at is null)`;

/**
 * A partner's view of the paid orders filled with its units. Until a unit's installer sets out, the partner may swap
 * it for another free unit of its own of the same model: the quantity never changes, the old unit goes back to the
 * partner's free stock, and every swap is logged. Units that did not reach the customer can be sent again.
 */
@Injectable()
export class DeviceOrderSwaps {
  constructor(
    @Inject(DeviceOrderRepository) private readonly orders: DeviceOrderRepository,
    @Inject(DeviceOrderService) private readonly service: DeviceOrderService,
    @Inject(FleetSyncRetries) private readonly fleet: FleetSyncRetries,
  ) {}

  /** Orders holding this partner's units, with only those units: allocated ones by default, or paid ones still waiting for units. */
  async list(partnerId: string, query: PartnerOrderQuery = {}) {
    const paid = query.state === 'paid';
    const status = STATUSES.includes(query.status as PartnerOrderStatus) ? query.status as PartnerOrderStatus : null;
    const page = Math.max(1, Math.floor(Number(query.page) || 1));
    const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit) || 25)));
    const wanted = paid ? ['paid', 'paid_late'] : ['allocated'];
    const em = await this.orders.em();
    const rows = await em.execute<DeviceOrderRow[]>(
      `select o.* from device_orders o where o.state in (${wanted.map(() => '?').join(',')}) and (?::text is null or o.id = ?)
         and (o.state <> 'allocated' or exists (select 1 from device_order_units u where u.order_id = o.id and u.partner_id = ? and u.removed_at is null))
       order by coalesce(o.allocated_at, o.paid_at) desc, o.id limit 2000`, [...wanted, query.only ?? null, query.only ?? null, partnerId]);
    const views = await this.present(partnerId, rows);
    const matching = status ? views.filter((v) => v.status === status) : views;
    return { orders: matching.slice((page - 1) * limit, page * limit), total: matching.length, page, limit };
  }

  /** This partner's free units of the same model that could replace the given one, oldest first; q matches the IMEI's last digits. */
  async replacements(partnerId: string, orderId: string, deviceId: string, query: { q?: unknown; page?: unknown; limit?: unknown } = {}) {
    const order = await this.orders.find(orderId);
    if (!order) throw notFound();
    await this.ownUnit(await this.orders.em(), orderId, deviceId, partnerId);
    const digits = typeof query.q === 'string' ? query.q.replace(/\D/g, '').slice(0, 15) : '';
    const page = Math.max(1, Math.floor(Number(query.page) || 1));
    const limit = Math.min(200, Math.max(1, Math.floor(Number(query.limit) || 50)));
    const units = await (await this.orders.em()).execute<{ id: string; imei: string; created_at: Date; total: number }[]>(
      `select f.id, f.imei, f.created_at, count(*) over ()::int total from (${FREE_UNITS}) f where f.partner_id = ? and (? = '' or f.imei like '%' || ?)
       order by f.created_at, f.imei limit ? offset ?`,
      [SYSTEM_TENANT_ID, order.manufacturer, order.model, partnerId, digits, digits, limit, (page - 1) * limit]);
    return { units: units.map((u) => ({ deviceId: u.id, imei: u.imei, addedAt: at(u.created_at) })), total: units[0]?.total ?? 0, page, limit };
  }

  async swap(partnerId: string, actorId: string, input: SwapInput) {
    const replacementDeviceId = typeof input.replacementDeviceId === 'string' ? input.replacementDeviceId.trim() : '';
    if (!replacementDeviceId) throw new DeviceOrderError('INVALID_REPLACEMENT', 'Pick the unit to use instead.', { deviceId: input.deviceId });
    return this.swapMany(partnerId, actorId, input.orderId, [{ deviceId: input.deviceId, replacementDeviceId }], input.reason);
  }

  /** Several swaps in one order, all or nothing: on any refusal nothing changes and the error names the unit. */
  async swapMany(partnerId: string, actorId: string, orderId: string, input: unknown, reasonInput?: unknown) {
    const pairs = parsePairs(input);
    const reason = typeof reasonInput === 'string' ? reasonInput.trim().slice(0, 500) || null : null;
    const peek = await this.orders.find(orderId);
    if (!peek) throw notFound();
    const done = await this.orders.transaction(async (tx) => {
      await this.orders.lockModel(tx, peek.manufacturer, peek.model);
      const order = (await this.orders.lockOrder(tx, orderId))!;
      const jobs = await this.jobs(tx, pairs.map((p) => p.deviceId), true);
      const moved = [];
      for (const pair of pairs) {
        moved.push(await this.swapOne(tx, order, partnerId, actorId, pair, jobs.get(pair.deviceId)?.lock ?? 'none', reason)
          .catch((e: unknown) => { throw e instanceof DeviceOrderError ? new DeviceOrderError(e.code, e.message, { ...e.extra, deviceId: pair.deviceId }) : e; }));
      }
      return { order, moved };
    });
    // The new unit always follows the customer: a handover running at the same time may have read the old list.
    if (done.order.tenant_id) {
      const returned = done.moved.filter((m) => m.withCustomer).map((m) => m.oldId);
      if (returned.length) await this.fleet.run({ kind: 'return-units', tenantId: done.order.tenant_id, deviceIds: returned });
      await this.fleet.run({ kind: 'transfer-units', tenantId: done.order.tenant_id, deviceIds: done.moved.map((m) => m.newId), orderId });
    }
    return {
      order: (await this.list(partnerId, { only: orderId })).orders[0] ?? null,
      swaps: done.moved.map((m) => ({ oldImei: m.oldImei, newImei: m.newImei })),
    };
  }

  /** Sends a paid order's units to the customer again after the move failed. Safe to repeat. */
  async resend(partnerId: string, orderId: string) {
    const order = await this.orders.find(orderId);
    if (!order) throw notFound();
    const units = await this.orders.units([orderId]);
    if (!units.some((u) => u.partner_id === partnerId)) throw notFound();
    if (order.state !== 'allocated' || !order.tenant_id) {
      throw new DeviceOrderError('TRANSFER_NOT_FAILED', 'This order has not been handed to the customer yet, so there is nothing to send again.');
    }
    if (order.transfer_failed_at) {
      const missing = await this.fleet.transferNow(order.tenant_id, orderId, units.map((u) => u.device_id));
      if (missing.length) {
        throw new DeviceOrderError('TRANSFER_REFUSED', 'Some units still did not reach the customer. Contact support.', { deviceIds: missing });
      }
    }
    return (await this.list(partnerId, { only: orderId })).orders[0]!;
  }

  async swaps(orderId: string) {
    return (await this.orders.em()).execute<{ old_imei: string; new_imei: string; reason: string | null; at: Date }[]>(
      'select old_imei, new_imei, reason, at from device_order_swaps where order_id = ? order by id', [orderId]);
  }

  private async swapOne(tx: OrderTx, order: DeviceOrderRow, partnerId: string, actorId: string, pair: SwapPair, lock: UnitLock, reason: string | null) {
    const unit = await this.ownUnit(tx, order.id, pair.deviceId, partnerId);
    if (unit.removed_at) throw new DeviceOrderError('UNIT_ALREADY_SWAPPED', 'This unit was already swapped out of the order.');
    if (order.state !== 'allocated') throw notFound();
    if (lock !== 'none') throw started(lock);
    const [old] = await tx.execute<{ tenant_id: string; vehicle_id: string | null; hold_cause: string | null }[]>(
      'select tenant_id, vehicle_id, hold_cause from fleet_devices where id = ? for update', [unit.device_id]);
    if (!old || old.vehicle_id) throw started('fitted');
    const withCustomer = old.tenant_id === order.tenant_id && old.hold_cause === null;
    if (!withCustomer && !(old.tenant_id === SYSTEM_TENANT_ID && old.hold_cause === 'stock_offer')) {
      throw new DeviceOrderError('INVALID_REPLACEMENT', 'This unit can no longer be swapped.');
    }
    const [fresh] = await tx.execute<{ id: string; imei: string }[]>(
      `with picked as (select f.id from (${FREE_UNITS}) f where f.id = ? and f.partner_id = ?)
       update fleet_devices d set hold_cause = 'stock_offer', held_at = now(), hold_reason = ?, updated_at = now()
       from picked where d.id = picked.id and ${freePlatformStockSql('d')} returning d.id, d.imei`,
      [SYSTEM_TENANT_ID, order.manufacturer, order.model, pair.replacementDeviceId, partnerId, `device order ${order.id}`, SYSTEM_TENANT_ID]);
    if (!fresh) {
      const [own] = await tx.execute<{ id: string }[]>(`select d.id from fleet_devices d
          join device_partner_restocks r on r.imei = d.imei and r.status = 'approved' and r.partner_id::text = ?
        where d.id = ? and lower(trim(d.manufacturer)) = lower(?) and lower(trim(d.model)) = lower(?)`,
      [partnerId, pair.replacementDeviceId, order.manufacturer, order.model]);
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
    return { oldId: unit.device_id, newId: fresh.id, oldImei: unit.imei, newImei: fresh.imei, withCustomer };
  }

  /** The job deciding each unit's lock; with lockRows, the jobs are locked so an installer setting out waits for the swap. */
  private async jobs(tx: Pick<OrderTx, 'execute'>, deviceIds: string[], lockRows = false) {
    const byUnit = new Map<string, JobRow>();
    if (!deviceIds.length) return byUnit;
    const marks = deviceIds.map(() => '?').join(',');
    if (lockRows) {
      await tx.execute(`select o.id from installation_orders o join installation_device_assignments a on a.order_id = o.id
        where a.fleet_device_id in (${marks}) order by o.id for update of o`, deviceIds);
    }
    for (const job of await tx.execute<JobRow[]>(JOBS_OF(marks), deviceIds)) {
      const seen = byUnit.get(job.device_id);
      if (!seen || LOCK_RANK[job.lock] > LOCK_RANK[seen.lock]
        || (LOCK_RANK[job.lock] === LOCK_RANK[seen.lock] && new Date(job.created_at) > new Date(seen.created_at))) byUnit.set(job.device_id, job);
    }
    return byUnit;
  }

  private async present(partnerId: string, rows: DeviceOrderRow[]) {
    if (!rows.length) return [];
    const em = await this.orders.em();
    const ids = rows.map((r) => r.id);
    const marks = ids.map(() => '?').join(',');
    const mine = (await this.orders.units(ids)).filter((u) => u.partner_id === partnerId);
    const stock = new Map((mine.length ? await em.execute<{ id: string; created_at: Date }[]>(
      `select id, created_at from fleet_devices where id in (${mine.map(() => '?').join(',')})`, mine.map((u) => u.device_id)) : []).map((d) => [d.id, d.created_at]));
    const jobs = await this.jobs(em, mine.map((u) => u.device_id));
    const customers = new Map((await em.execute<{ id: string; applicant_type: string | null; organization_type: string | null; city: string | null; state: string | null }[]>(
      `select o.id, a.applicant_type, s.organization_type, a.city, a.state from device_orders o
       left join lateral (select x.applicant_type, x.city, x.state from onboarding_applications x
         where x.id = o.application_id or x.tenant_id::text = o.tenant_id order by (x.id = o.application_id) desc, x.created_at desc limit 1) a on true
       left join lateral (select t.organization_type from system_tenant_onboardings t where t.tenant_id::text = o.tenant_id
         and t.organization_type in ('enterprise', 'owner_operator') order by t.created_at desc limit 1) s on true
       where o.id in (${marks})`, ids)).map((c) => [c.id, c]));
    const pickupIds = [...new Set(rows.map((r) => r.pickup_location_id).filter((p): p is string => !!p))];
    const pickups = new Map((pickupIds.length ? await em.execute<{ id: string; name: string; area: string; state: string }[]>(
      `select id, name, area, state from pickup_locations where id in (${pickupIds.map(() => '?').join(',')})`, pickupIds) : []).map((p) => [p.id, p]));
    return rows.map((o) => {
      const own = mine.filter((u) => u.order_id === o.id);
      const units = own.map((u) => this.unitView(u, o, stock.get(u.device_id) ?? null, jobs.get(u.device_id)));
      const c = customers.get(o.id);
      const type = c?.applicant_type ?? c?.organization_type ?? null;
      const fitted = own.map((u) => jobs.get(u.device_id)?.completed_at).filter((d): d is Date => !!d);
      const status: PartnerOrderStatus = o.transfer_failed_at ? 'transfer_failed'
        : units.length && units.every((u) => u.lock === 'fitted') ? 'finished'
        : units.some((u) => u.installation) ? 'in_progress' : 'new';
      const p = o.pickup_location_id ? pickups.get(o.pickup_location_id) : undefined;
      return {
        id: o.id, state: o.state, status,
        customer: { name: o.organisation, type: type === 'enterprise' || type === 'owner_operator' ? type : null, city: c?.city ?? null, state: c?.state ?? null },
        manufacturer: o.manufacturer, model: o.model, quantity: o.quantity,
        pickup: o.pickup_location_id ? { id: o.pickup_location_id, name: p?.name ?? null, city: p?.area ?? null, state: p?.state ?? o.place_state } : null,
        paidAt: at(o.paid_at), allocatedAt: at(o.allocated_at),
        transferFailedAt: at(o.transfer_failed_at), transferProblem: o.transfer_failed_at ? o.transfer_problem ?? null : null,
        lastFittedAt: fitted.length ? new Date(Math.max(...fitted.map((d) => new Date(d).getTime()))) : null,
        units,
      };
    });
  }

  private unitView(u: OrderUnit, order: DeviceOrderRow, addedAt: Date | null, job: JobRow | undefined) {
    const lock = job?.lock ?? 'none';
    return {
      deviceId: u.device_id, imei: u.imei, addedAt: at(addedAt), lock, installationStarted: lock === 'being_fitted' || lock === 'fitted',
      swappable: order.state === 'allocated' && lock === 'none',
      installation: job ? {
        jobId: job.job_id, status: job.status, scheduledAt: at(job.scheduled_date), timeSlot: job.time_slot, installerName: job.installer_name,
        vehicle: job.registration ? { registration: job.registration, make: job.make, model: job.vehicle_model } : null,
      } : null,
    };
  }

  private async ownUnit(tx: Pick<OrderTx, 'execute'>, orderId: string, deviceId: string, partnerId: string): Promise<OrderUnit> {
    const [unit] = await tx.execute<OrderUnit[]>(
      'select * from device_order_units where order_id = ? and device_id = ? and partner_id = ?', [orderId, deviceId, partnerId]);
    if (!unit) throw notFound();
    return unit;
  }
}

function parsePairs(input: unknown): SwapPair[] {
  if (!Array.isArray(input) || !input.length || input.length > MAX_SWAPS) {
    throw new DeviceOrderError('INVALID_REPLACEMENT', `Send between 1 and ${MAX_SWAPS} swaps.`);
  }
  const pairs = input.map((p: { deviceId?: unknown; replacementDeviceId?: unknown } | null) => ({
    deviceId: typeof p?.deviceId === 'string' ? p.deviceId.trim() : '',
    replacementDeviceId: typeof p?.replacementDeviceId === 'string' ? p.replacementDeviceId.trim() : '',
  }));
  for (const p of pairs) {
    if (!p.deviceId) throw new DeviceOrderError('INVALID_REPLACEMENT', 'Name the unit to take out.');
    if (!p.replacementDeviceId) throw new DeviceOrderError('INVALID_REPLACEMENT', 'Pick the unit to use instead.', { deviceId: p.deviceId });
    if (p.replacementDeviceId === p.deviceId) throw new DeviceOrderError('INVALID_REPLACEMENT', 'Pick a different unit.', { deviceId: p.deviceId });
  }
  const outs = new Set(pairs.map((p) => p.deviceId));
  const ins = new Set(pairs.map((p) => p.replacementDeviceId));
  if (outs.size !== pairs.length || ins.size !== pairs.length) throw new DeviceOrderError('INVALID_REPLACEMENT', 'Each unit can appear only once.');
  const clash = pairs.find((p) => outs.has(p.replacementDeviceId));
  if (clash) throw new DeviceOrderError('INVALID_REPLACEMENT', 'A unit being taken out cannot also go in.', { deviceId: clash.deviceId });
  return pairs;
}

/** Raw queries give timestamps as text; the API always answers with ISO times. */
const at = (v: Date | string | null | undefined) => (v ? new Date(v) : null);
const notFound = () => new DeviceOrderError('ORDER_NOT_FOUND', 'Order not found.');
const started = (lock: UnitLock) => new DeviceOrderError('INSTALLATION_STARTED', lock === 'set_out'
  ? 'The installer has set out with this unit, so it can no longer be swapped.'
  : lock === 'fitted' ? 'This unit is fitted, so it can no longer be swapped.'
  : 'Installation has started on this unit, so it can no longer be swapped.', { lock });
