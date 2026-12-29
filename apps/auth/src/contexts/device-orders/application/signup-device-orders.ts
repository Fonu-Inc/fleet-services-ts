import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { moveForCharge, reservationEndsAt } from '../domain/device-order-state';
import { DeviceOrderError } from '../domain/device-order-errors';
import { availableAt, planAllocation, type Demand, type SupplierStock } from '../domain/stock-feasibility';
import { DeviceOrderRepository, modelLockKey, type DeviceOrderRow, type OrderTx } from '../infrastructure/device-order.repository';

export type SignupLine = { modelId: string; quantity: number };
export type SignupReservation = {
  applicationId: string; reference: string; email: string; organisation: string;
  pickupLocationId: string | null; amountKobo: number; deviceCount: number; lines: SignupLine[];
};

/**
 * A sign-up pays for its plan and devices in one onboarding payment. Pressing Pay reserves each
 * model's quantity as a device order tied to that payment, under the same model lock as other
 * orders; the units themselves are claimed only once the payment is confirmed.
 */
@Injectable()
export class SignupDeviceOrders {
  constructor(@Inject(DeviceOrderRepository) private readonly orders: DeviceOrderRepository) {}

  get enabled() { return this.orders.enabled; }

  /** Inside the checkout transaction. Refuses with every short line, or reserves them all. */
  async reserve(tx: OrderTx, input: SignupReservation) {
    const want = new Map<string, number>();
    for (const line of input.lines) want.set(line.modelId, (want.get(line.modelId) ?? 0) + line.quantity);
    const models = await this.models(tx, [...want.keys()]);
    const [pickup] = input.pickupLocationId
      ? await tx.execute<{ state: string }[]>('select state from pickup_locations where id = ?', [input.pickupLocationId]) : [];
    const place = pickup?.state ?? null;
    const short = [];
    for (const m of models) {
      await this.orders.lockModel(tx, m.manufacturer, m.model);
      const available = availableAt(await this.orders.suppliers(tx, m.manufacturer, m.model),
        await this.orders.heldDemands(tx, m.id, undefined, input.applicationId), place);
      if (want.get(m.id)! > available) short.push({ modelId: m.id, model: m.model, available, requested: want.get(m.id)! });
    }
    if (short.length) {
      throw new DeviceOrderError('NOT_ENOUGH_STOCK',
        `Not enough in stock: ${short.map((s) => `${s.available} of ${s.requested} ${s.model}`).join(', ')}. Pick another model or wait.`,
        { lines: short.map(({ model: _model, ...s }) => s) });
    }
    await this.end(tx, input.applicationId, 'failed', 'replaced by a new sign-up checkout');
    for (const m of models) {
      const quantity = want.get(m.id)!;
      await this.orders.insert(tx, {
        id: `ORD-${randomUUID()}`, tenant_id: null, application_id: input.applicationId, catalog_id: m.id,
        manufacturer: m.manufacturer, model: m.model, quantity, pickup_location_id: input.pickupLocationId, place_state: place,
        email: input.email, organisation: input.organisation,
        amount_kobo: Math.max(1, Math.round(input.amountKobo * quantity / Math.max(1, input.deviceCount))),
      }, input.reference);
    }
  }

  /** The checkout page is open: the reservation holds for the payment window. */
  started(reference: string) {
    return this.settle(reference, 'in_progress', 'sign-up payment started');
  }

  /** Moves the payment's orders as the provider reported; repeats and stale reports change nothing. */
  async settle(reference: string, charge: 'in_progress' | 'paid' | 'failed', reason: string) {
    if (!this.enabled) return;
    await this.orders.transaction(async (tx) => {
      const orders = await this.forPayment(tx, reference);
      await this.lockModels(tx, orders.map((o) => o.catalog_id));
      for (const order of orders) {
        const locked = (await this.orders.lockOrder(tx, order.id))!;
        const ends = reservationEndsAt(locked.state, new Date(locked.reserved_at));
        if (ends && ends.getTime() <= Date.now()) await this.orders.move(tx, locked, 'expired', 'sign-up payment not finished in time');
        const next = moveForCharge(locked.state, charge);
        if (next) await this.orders.move(tx, locked, next, reason, next === 'paid' || next === 'paid_late' ? { paid_at: new Date() } : {});
      }
    });
  }

  /**
   * Units for one paid line, inside the claim's transaction: as many as fit while every other
   * live reservation still fits, the ready partner with most free units first, oldest units first.
   * A payment within its reservation is owed its quantity even if that leaves another order short.
   */
  async take(tx: OrderTx, applicationId: string, reference: string, modelId: string, quantity: number): Promise<string[]> {
    if (quantity < 1) return [];
    const [m] = await this.models(tx, [modelId]);
    if (!m) return [];
    await this.orders.lockModel(tx, m.manufacturer, m.model);
    const [own] = await tx.execute<{ place_state: string | null; state: string }[]>(
      'select place_state, state from device_orders where payment_reference = ? and catalog_id = ? limit 1', [reference, modelId]);
    const suppliers = await this.orders.suppliers(tx, m.manufacturer, m.model);
    const others = await this.orders.heldDemands(tx, m.id, undefined, applicationId);
    const place = own?.place_state ?? null;
    const plan = largestPlan(suppliers, others, place, quantity) ?? (own?.state === 'paid' ? largestPlan(suppliers, [], place, quantity) : null);
    const ids: string[] = [];
    for (const [partnerId, count] of plan ?? []) {
      ids.push(...(await this.orders.takeFree(tx, m.manufacturer, m.model, partnerId, count, `sign-up payment ${reference}`)).map((u) => u.id));
    }
    return ids;
  }

  /**
   * After the claim, in its transaction: a fully claimed order is allocated. A short one keeps its payment and waits in
   * choosing while the applicant picks other models or waits in the sign-up's shortfall step; the plan stands.
   */
  async finish(tx: OrderTx, reference: string, got: Map<string, number>) {
    for (const order of await this.forPayment(tx, reference)) {
      if (order.state !== 'paid' && order.state !== 'paid_late') continue;
      const locked = (await this.orders.lockOrder(tx, order.id))!;
      const units = got.get(locked.catalog_id) ?? 0;
      if (units >= locked.quantity) {
        await this.orders.move(tx, locked, 'allocated', `${locked.quantity} units claimed for sign-up payment ${reference}`, { allocated_at: new Date() });
        await this.orders.leaveWaitlist(tx, locked);
      } else {
        await this.orders.move(tx, locked, 'choosing',
          `${locked.quantity - units} of ${locked.quantity} units short at sign-up; the applicant chooses again`,
          { missing_quantity: locked.quantity - units });
      }
    }
  }

  /** A shortfall row was settled: once nothing of its payment and model is still short, the order is allocated. */
  async shortfallResolved(tx: OrderTx, shortfallId: string) {
    const orders = await tx.execute<DeviceOrderRow[]>(`select o.* from device_orders o join onboarding_stock_shortfalls s
        on s.payment_reference = o.payment_reference and s.model_id = o.catalog_id
      where s.id = ? and o.state = 'choosing'
        and not exists (select 1 from onboarding_stock_shortfalls x where x.payment_reference = s.payment_reference
          and x.model_id = s.model_id and x.short > 0 and x.status <> 'resolved')
      for update of o`, [shortfallId]);
    for (const order of orders) {
      await this.orders.move(tx, order, 'allocated', 'the applicant chose again for the trackers that ran out',
        { allocated_at: new Date(), missing_quantity: null });
    }
  }

  /** Takes every model's lock up front in one order, so two claims over the same models cannot deadlock. */
  async lockModels(tx: OrderTx, modelIds: string[]) {
    for (const m of await this.models(tx, [...new Set(modelIds)])) await this.orders.lockModel(tx, m.manufacturer, m.model);
  }

  /** Ends the application's reserved and paying orders, so their stock is free again at once. */
  async end(tx: OrderTx, applicationId: string, to: 'failed', reason: string) {
    const open = await tx.execute<DeviceOrderRow[]>(
      `select * from device_orders where application_id = ? and state in ('reserved','paying') order by id for update`, [applicationId]);
    for (const order of open) await this.orders.move(tx, order, to, reason);
  }

  async forApplication(applicationId: string) {
    return this.orders.forOwner({ applicationId });
  }

  private forPayment(tx: OrderTx, reference: string) {
    return tx.execute<DeviceOrderRow[]>('select * from device_orders where payment_reference = ? order by id', [reference]);
  }

  private async models(tx: OrderTx, ids: string[]) {
    if (!ids.length) return [];
    const rows = await tx.execute<{ id: string; manufacturer: string; model: string }[]>(
      `select id, manufacturer, model from system_device_models where id in (${ids.map(() => '?').join(',')})`, ids);
    return rows.sort((a, b) => modelLockKey(a.manufacturer, a.model).localeCompare(modelLockKey(b.manufacturer, b.model)));
  }
}

/** The plan for the most units, up to quantity, that fit beside the other reservations. */
function largestPlan(suppliers: SupplierStock[], others: Demand[], place: string | null, quantity: number) {
  let lo = 0, hi = quantity;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (planAllocation(suppliers, others, { place, quantity: mid })) lo = mid; else hi = mid - 1;
  }
  return lo ? planAllocation(suppliers, others, { place, quantity: lo }) : null;
}
