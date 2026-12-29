import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { errorMessage } from '@shared/errors';
import type { ChargeVerification, PaymentGateway } from '../../payments/payment-gateway.port';
import { PlatformAlertPublisher } from '../../../platform-alert.publisher';
import { DeviceSetupRequestPricingService } from '@auth/device-stock/application/services/device-setup-request-pricing.service';
import { moveForCharge, reservationEndsAt, type ChargeState, type DeviceOrderState } from '../domain/device-order-state';
import { DeviceOrderError } from '../domain/device-order-errors';
import { availableAt, planAllocation } from '../domain/stock-feasibility';
import { DeviceOrderRepository, StaleOrderError, type DeviceOrderRow, type OrderTx } from '../infrastructure/device-order.repository';
import { DEVICE_ORDER_GATEWAY } from './device-order-gateway';

export const MAX_ORDER_QUANTITY = 500;

export type OrderActor = { tenantId: string; email: string };
export type CreateOrderInput = { modelId: unknown; quantity: unknown; pickupLocationId: unknown; expectedAmountKobo: unknown; redirectUrl?: unknown };
export type ChargeReport = { state: ChargeState; amountKobo?: number | null; currency?: string | null; reason: string };
type Allocated = (order: DeviceOrderRow) => Promise<void>;

/**
 * Pay-first device orders. Pressing Pay reserves a quantity (never units) under the model lock
 * and starts payment; the platform picks exact units only after the money is confirmed.
 */
@Injectable()
export class DeviceOrderService {
  private readonly logger = new Logger(DeviceOrderService.name);
  private readonly allocatedHooks: Allocated[] = [];

  constructor(
    @Inject(DeviceOrderRepository) private readonly orders: DeviceOrderRepository,
    @Inject(DeviceSetupRequestPricingService) private readonly pricing: DeviceSetupRequestPricingService,
    @Inject(DEVICE_ORDER_GATEWAY) private readonly gateway: PaymentGateway,
    @Optional() @Inject(PlatformAlertPublisher) private readonly alerts?: PlatformAlertPublisher,
  ) {}

  /** Work that follows a committed allocation, such as the move to the customer and the partner's notice. Hooks must not throw. */
  onAllocated(hook: Allocated) { this.allocatedHooks.push(hook); }

  async stock(tenantId: string, pickupLocationId: unknown) {
    const place = await this.pickup(pickupLocationId);
    const unit = await this.pricing.chargesFor(tenantId, 1, await this.orders.em()).then((c) => c.totalKobo, () => null);
    const em = await this.orders.em();
    const models = await em.execute<{ id: string; manufacturer: string; model: string }[]>(
      `select id, manufacturer, model from system_device_models where status = 'supported' order by manufacturer, model`);
    const result = [];
    for (const m of models) {
      const available = await this.orders.transaction(async (tx) =>
        availableAt(await this.orders.suppliers(tx, m.manufacturer, m.model), await this.orders.heldDemands(tx, m.id), place.state));
      result.push({ modelId: m.id, manufacturer: m.manufacturer, model: m.model, available, unitPriceKobo: unit });
    }
    return { models: result };
  }

  async create(actor: OrderActor, input: CreateOrderInput) {
    const quantity = Number(input.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QUANTITY) {
      throw new DeviceOrderError('INVALID_ORDER', `Quantity must be between 1 and ${MAX_ORDER_QUANTITY}.`);
    }
    const model = await this.model(input.modelId);
    const place = await this.pickup(input.pickupLocationId);
    const amountKobo = (await this.pricing.chargesFor(actor.tenantId, quantity, await this.orders.em()).catch((e: unknown) => {
      throw new DeviceOrderError('INVALID_ORDER', errorMessage(e));
    })).totalKobo;
    if (Number(input.expectedAmountKobo) !== amountKobo) {
      throw new DeviceOrderError('PRICE_CHANGED', 'The price has changed. Check the new total before paying.', { amountKobo });
    }
    const em = await this.orders.em();
    const [org] = await em.execute<{ name: string | null }[]>(
      "select branding->>'organizationName' name from auth_organization_settings where tenant_id = ?", [actor.tenantId]);
    const id = `ORD-${randomUUID()}`;
    const order = await this.orders.transaction(async (tx) => {
      await this.orders.lockModel(tx, model.manufacturer, model.model);
      const open = await this.orders.openFor(tx, actor.tenantId, model.id);
      if (open) throw new DeviceOrderError('ORDER_IN_PROGRESS', 'You already have a payment in progress for this model.', { orderId: open.id });
      const available = availableAt(await this.orders.suppliers(tx, model.manufacturer, model.model), await this.orders.heldDemands(tx, model.id), place.state);
      if (quantity > available) {
        throw new DeviceOrderError('NOT_ENOUGH_STOCK', available
          ? `Only ${available} ${model.model} available. Pick another model or join the waiting list.`
          : `${model.model} is out of stock. Pick another model or join the waiting list.`, { available, requested: quantity });
      }
      await this.orders.insert(tx, {
        id, tenant_id: actor.tenantId, application_id: null, catalog_id: model.id, manufacturer: model.manufacturer, model: model.model,
        quantity, pickup_location_id: place.id, place_state: place.state, email: actor.email, organisation: org?.name || actor.email, amount_kobo: amountKobo,
      });
      return (await this.orders.find(id, tx))!;
    });
    return this.startPayment(order, typeof input.redirectUrl === 'string' ? input.redirectUrl : undefined);
  }

  /** Outside any lock: the provider is slow and the reservation already stands. */
  private async startPayment(order: DeviceOrderRow, redirectUrl?: string) {
    if (this.gateway.demo) {
      await this.report(order.id, { state: 'paid', amountKobo: Number(order.amount_kobo), currency: 'NGN', reason: 'demo payment settled at once' });
      return { order: await this.view(order.id), authorizationUrl: null };
    }
    try {
      const charge = await this.gateway.initiateCharge({
        reference: order.id, amountKobo: Number(order.amount_kobo), customerEmail: order.email, redirectUrl,
        metadata: { kind: 'device_order', orderId: order.id },
      });
      await this.orders.transaction((tx) => this.orders.update(tx, order.id, { provider: charge.provider, authorization_url: charge.authorizationUrl }));
      return { order: await this.view(order.id), authorizationUrl: charge.authorizationUrl };
    } catch (error) {
      // A late success for this reference still lands as paid_late, so failing it here loses nothing.
      await this.report(order.id, { state: 'failed', reason: `payment could not be started: ${errorMessage(error)}` });
      throw new DeviceOrderError('PAYMENT_UNAVAILABLE', 'Payment could not be started. Try again in a moment.');
    }
  }

  /** Asks the provider where the payment stands, for a customer back from checkout or a late callback. */
  async verify(orderId: string, tenantId?: string) {
    const order = await this.owned(orderId, tenantId);
    if (order.provider && !this.gateway.demo) {
      const charge = await this.gateway.verifyCharge(order.id);
      await this.report(order.id, { ...chargeReport(charge), reason: 'provider status check' });
    } else {
      await this.expire(order.id);
    }
    return this.view(order.id, tenantId);
  }

  /**
   * Every provider event and timer lands here. Under the model lock and the order's row lock, the
   * order first expires if its time ran out, then takes the move the event asks for; a repeated or
   * stale event finds nothing to do.
   */
  async report(orderId: string, event: ChargeReport): Promise<DeviceOrderState | null> {
    const peek = await this.orders.find(orderId);
    if (!peek) return null;
    let allocated: DeviceOrderRow | null = null;
    const state = await this.orders.transaction(async (tx) => {
      await this.orders.lockModel(tx, peek.manufacturer, peek.model);
      const order = (await this.orders.lockOrder(tx, orderId))!;
      await this.expireIfDue(tx, order);
      const next = moveForCharge(order.state, event.state);
      if (!next) return order.state;
      if (next === 'paid' || next === 'paid_late') {
        const paid = event.amountKobo ?? null;
        await this.orders.move(tx, order, next, event.reason, { paid_kobo: paid, paid_at: new Date() });
        if (paid !== Number(order.amount_kobo) || (event.currency && event.currency !== 'NGN')) {
          await this.refund(tx, order, `paid ${paid ?? 'an unknown amount'} ${event.currency ?? ''} against ${order.amount_kobo} kobo`.trim(), paid ?? 0);
          return order.state;
        }
        if (await this.allocate(tx, order)) allocated = order;
        return order.state;
      }
      await this.orders.move(tx, order, next, event.reason);
      return order.state;
    });
    if (allocated) for (const hook of this.allocatedHooks) await hook(allocated);
    return state;
  }

  async expire(orderId: string) {
    const peek = await this.orders.find(orderId);
    if (!peek) return;
    await this.orders.transaction(async (tx) => {
      await this.orders.lockModel(tx, peek.manufacturer, peek.model);
      const order = await this.orders.lockOrder(tx, orderId);
      if (order) await this.expireIfDue(tx, order);
    });
  }

  private async expireIfDue(tx: OrderTx, order: DeviceOrderRow) {
    const ends = reservationEndsAt(order.state, new Date(order.reserved_at));
    if (ends && ends.getTime() <= Date.now()) {
      await this.orders.move(tx, order, 'expired', order.state === 'paying' ? 'payment not finished within an hour' : 'reservation not paid within 15 minutes');
    }
  }

  /**
   * Picks exact units: the ready partner with most free units first, its oldest units first, while
   * every other live reservation still fits. A late payment never takes units another order holds.
   */
  private async allocate(tx: OrderTx, order: DeviceOrderRow) {
    const suppliers = await this.orders.suppliers(tx, order.manufacturer, order.model);
    const others = await this.orders.heldDemands(tx, order.catalog_id, order.id);
    const me = { place: order.place_state, quantity: order.quantity };
    const plan = planAllocation(suppliers, others, me) ?? (order.state === 'paid' ? planAllocation(suppliers, [], me) : null);
    if (!plan) {
      await this.refund(tx, order, order.state === 'paid_late' ? 'paid after the reservation ended and the stock is gone' : 'units could not be allocated', Number(order.paid_kobo));
      return false;
    }
    let taken = 0;
    for (const [partnerId, count] of plan) taken += (await this.orders.takeUnits(tx, order, partnerId, count)).length;
    // Only code outside the model lock could have taken a unit in between; the whole payment retries.
    if (taken !== order.quantity) throw new StaleOrderError(order.id, order.state);
    await this.orders.move(tx, order, 'allocated', `${taken} units allocated`, { allocated_at: new Date() });
    await this.orders.leaveWaitlist(tx, order);
    if (order.tenant_id) await this.recordPurchase(tx, order);
    return true;
  }

  /** Invoice, payment row and licence devices, as a paid stock offer had them. Only for units the customer actually gets. */
  private async recordPurchase(tx: OrderTx, order: DeviceOrderRow) {
    const paidAt = new Date(order.paid_at ?? Date.now());
    await this.pricing.recordStockPurchase(tx, {
      tenantId: order.tenant_id!, reference: order.id, provider: order.provider ?? (this.gateway.demo ? 'demo' : this.gateway.name),
      amountKobo: Number(order.paid_kobo), quantity: order.quantity, paidAt, email: order.email, organisation: order.organisation,
    });
    await this.pricing.activateFirstStockPurchase(tx, order.tenant_id!, order.quantity, paidAt);
  }

  private async refund(tx: OrderTx, order: DeviceOrderRow, reason: string, amountKobo: number) {
    await this.orders.move(tx, order, 'refunding', reason, { refund_kobo: amountKobo });
    await this.alerts?.raise({
      alertType: 'billing_alerts', severity: 'high', subject: 'Device order needs a refund',
      body: `Order ${order.id} (${order.organisation}) is being refunded: ${reason}.`, context: { orderId: order.id, amountKobo },
    });
  }

  /** Reserved and paying orders whose time ran out, so their stock shows as free again in their state too. */
  async expireDue() {
    for (const { id } of await this.orders.due()) {
      await this.expire(id).catch((e: unknown) => this.logger.warn(`device_order_expire_failed:${id}:${errorMessage(e)}`));
    }
  }

  /** Orders whose callback is late; the provider's own record settles them. */
  async checkProviders() {
    if (this.gateway.demo) return;
    for (const { id } of await this.orders.awaitingProvider()) {
      await this.verify(id).catch((e: unknown) => this.logger.warn(`device_order_verify_failed:${id}:${errorMessage(e)}`));
    }
  }

  async list(tenantId: string, states?: string) {
    const wanted = states?.split(',').map((s) => s.trim()).filter(Boolean) as DeviceOrderState[] | undefined;
    const rows = await this.orders.forOwner({ tenantId }, wanted);
    return { orders: await this.present(rows) };
  }

  async view(orderId: string, tenantId?: string) {
    const [view] = await this.present([await this.owned(orderId, tenantId)]);
    return view;
  }

  private async owned(orderId: string, tenantId?: string) {
    const order = await this.orders.find(orderId);
    if (!order || (tenantId && order.tenant_id !== tenantId)) throw new DeviceOrderError('ORDER_NOT_FOUND', 'Order not found.');
    return order;
  }

  async present(rows: DeviceOrderRow[]) {
    const units = await this.orders.units(rows.map((r) => r.id));
    const em = await this.orders.em();
    const pickups = new Map((await em.execute<{ id: string; name: string; state: string }[]>(
      `select id, name, state from pickup_locations where id in (${rows.map(() => '?').join(',') || "''"})`,
      rows.map((r) => r.pickup_location_id))).map((p) => [p.id, p]));
    const started = await this.startedUnits(units.map((u) => u.device_id));
    return rows.map((o) => {
      const ends = reservationEndsAt(o.state, new Date(o.reserved_at));
      return {
        id: o.id, state: o.state, modelId: o.catalog_id, manufacturer: o.manufacturer, model: o.model, quantity: o.quantity,
        pickup: o.pickup_location_id ? pickups.get(o.pickup_location_id) ?? { id: o.pickup_location_id, name: null, state: o.place_state } : null,
        amountKobo: Number(o.amount_kobo), reservedUntil: ends?.toISOString() ?? null,
        paymentReference: o.provider ? o.id : null, authorizationUrl: o.authorization_url,
        units: units.filter((u) => u.order_id === o.id).map((u) => ({ deviceId: u.device_id, imei: u.imei, installationStarted: started.has(u.device_id) })),
        refund: o.refund_kobo === null ? null : { amountKobo: Number(o.refund_kobo), state: o.state === 'refunded' ? 'done' : 'pending', at: o.refunded_at },
        createdAt: o.created_at, paidAt: o.paid_at, allocatedAt: o.allocated_at,
      };
    });
  }

  /** Units on a job the installer has started on site; swaps stop there. */
  async startedUnits(deviceIds: string[], tx?: OrderTx): Promise<Set<string>> {
    if (!deviceIds.length) return new Set();
    const rows = await (tx ?? await this.orders.em()).execute<{ device_id: string }[]>(
      `select a.fleet_device_id device_id from installation_device_assignments a join installation_orders o on o.id = a.order_id
       where a.fleet_device_id in (${deviceIds.map(() => '?').join(',')}) and o.status in ('in_progress','issue_reported','completed')`, deviceIds);
    return new Set(rows.map((r) => r.device_id));
  }

  async model(modelId: unknown) {
    if (typeof modelId !== 'string' || !modelId) throw new DeviceOrderError('INVALID_ORDER', 'Pick a device model.');
    const [m] = await (await this.orders.em()).execute<{ id: string; manufacturer: string; model: string }[]>(
      `select id, manufacturer, model from system_device_models where id = ? and status = 'supported'`, [modelId]);
    if (!m) throw new DeviceOrderError('INVALID_ORDER', 'That device model is not available.');
    return m;
  }

  async pickup(id: unknown) {
    if (typeof id !== 'string' || !id) throw new DeviceOrderError('INVALID_ORDER', 'Pick a pickup location.');
    const [p] = await (await this.orders.em()).execute<{ id: string; state: string }[]>(
      'select id, state from pickup_locations where id = ? and active', [id]);
    if (!p) throw new DeviceOrderError('INVALID_ORDER', 'That pickup location is not available.');
    return p;
  }
}

export function chargeReport(charge: ChargeVerification): Omit<ChargeReport, 'reason'> {
  if (charge.paid) return { state: 'paid', amountKobo: charge.amountKobo, currency: charge.currency };
  if (charge.unpaidStatus === 'failed') return { state: 'failed' };
  if (charge.unpaidStatus === 'abandoned') return { state: 'cancelled' };
  if (charge.inProgress) return { state: 'in_progress' };
  return { state: 'not_started' };
}

