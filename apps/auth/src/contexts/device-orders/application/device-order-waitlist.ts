import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { EVENT_BUS, signNotification, type EventBus } from '@shared/eventbus';
import { errorMessage } from '@shared/errors';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { TenantNotificationPublisher } from '../../../tenant-notification.publisher';
import { DeviceOrderError } from '../domain/device-order-errors';
import { availableAt, type Demand } from '../domain/stock-feasibility';
import { DeviceOrderRepository, FREE_UNITS, type OrderTx } from '../infrastructure/device-order.repository';
import { DeviceOrderService, MAX_ORDER_QUANTITY, nothingToChoose, type OrderActor } from './device-order.service';

export const STOCK_AVAILABLE_EVENT = 'device_order.stock_available';
/** A customer told about stock keeps first call on it this long; nothing is held for them. */
const NOTICE_PRIORITY_HOURS = 24;

type WaitlistRow = {
  id: string; tenant_id: string | null; application_id: string | null; catalog_id: string; quantity: number;
  pickup_location_id: string | null; place_state: string | null; email: string; organisation: string;
  joined_at: Date; notified_at: Date | null; manufacturer: string; model: string; pickup_name: string | null; order_id: string | null;
};
const ROWS = `select w.*, m.manufacturer, m.model, p.name pickup_name from device_order_waitlist w
  join system_device_models m on m.id = w.catalog_id left join pickup_locations p on p.id = w.pickup_location_id`;

/**
 * Customers waiting for a model. Nothing is held for anyone: when stock frees up, those who fit
 * are told in joining order to come and pay, and the first to pay gets the units.
 */
@Injectable()
export class DeviceOrderWaitlist {
  private readonly logger = new Logger(DeviceOrderWaitlist.name);
  constructor(
    @Inject(DeviceOrderRepository) private readonly orders: DeviceOrderRepository,
    @Inject(DeviceOrderService) private readonly service: DeviceOrderService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(TenantNotificationPublisher) private readonly notices?: TenantNotificationPublisher,
    @Optional() @Inject(EVENT_BUS) private readonly bus?: EventBus,
  ) {}

  async join(actor: OrderActor, input: { modelId?: unknown; quantity?: unknown; pickupLocationId?: unknown }) {
    const quantity = Number(input.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ORDER_QUANTITY) {
      throw new DeviceOrderError('INVALID_ORDER', `Quantity must be between 1 and ${MAX_ORDER_QUANTITY}.`);
    }
    const model = await this.service.model(input.modelId);
    const place = await this.service.pickup(input.pickupLocationId);
    const em = await this.orders.em();
    const [org] = await em.execute<{ name: string | null }[]>(
      "select branding->>'organizationName' name from auth_organization_settings where tenant_id = ?", [actor.tenantId]);
    const id = `WL-${randomUUID()}`;
    await this.orders.transaction(async (tx) => {
      await this.orders.lockModel(tx, model.manufacturer, model.model);
      const [waiting] = await tx.execute<{ id: string }[]>(
        'select id from device_order_waitlist where tenant_id = ? and application_id is null and order_id is null and catalog_id = ? and left_at is null', [actor.tenantId, model.id]);
      if (waiting) throw new DeviceOrderError('ALREADY_WAITING', 'You are already waiting for this model.', { id: waiting.id });
      const available = availableAt(await this.orders.suppliers(tx, model.manufacturer, model.model), await this.orders.heldDemands(tx, model.id), place.state);
      if (available >= quantity) throw new DeviceOrderError('STOCK_AVAILABLE', `${available} available now. Place your order instead.`, { available });
      await tx.execute(`insert into device_order_waitlist (id, tenant_id, catalog_id, quantity, pickup_location_id, place_state, email, organisation)
        values (?,?,?,?,?,?,?,?)`, [id, actor.tenantId, model.id, quantity, place.id, place.state, actor.email, org?.name || actor.email]);
    });
    return this.present((await this.rows('w.id = ?', [id]))[0]!);
  }

  async list(tenantId: string) {
    return { entries: (await this.rows('w.tenant_id = ? and w.application_id is null and w.order_id is null and w.left_at is null', [tenantId])).map((r) => this.present(r)) };
  }

  async leave(tenantId: string, id: string) {
    const left = await (await this.orders.em()).execute<{ id: string }[]>(
      'update device_order_waitlist set left_at = now() where id = ? and tenant_id = ? and application_id is null and order_id is null and left_at is null returning id', [id, tenantId]);
    if (!left.length) throw new DeviceOrderError('ORDER_NOT_FOUND', 'You are not waiting for this.');
  }

  /** A paid order whose trackers ran out waits for its own model; when units come in the customer is told to choose them. */
  async waitFor(tenantId: string, orderId: string) {
    const order = await this.orders.find(orderId);
    if (!order || order.tenant_id !== tenantId) throw new DeviceOrderError('ORDER_NOT_FOUND', 'Order not found.');
    await this.orders.transaction(async (tx) => {
      await this.orders.lockModel(tx, order.manufacturer, order.model);
      const locked = (await this.orders.lockOrder(tx, orderId))!;
      if (locked.state !== 'choosing' || locked.application_id) throw nothingToChoose();
      const available = availableAt(await this.orders.suppliers(tx, locked.manufacturer, locked.model),
        await this.orders.heldDemands(tx, locked.catalog_id, locked.id), locked.place_state);
      if (available >= locked.quantity) throw new DeviceOrderError('STOCK_AVAILABLE', `${available} available now. Choose them instead.`, { available });
      await tx.execute(`insert into device_order_waitlist (id, tenant_id, catalog_id, quantity, pickup_location_id, place_state, email, organisation, order_id)
        select ?, tenant_id, catalog_id, quantity, pickup_location_id, place_state, email, organisation, id from device_orders where id = ?
        on conflict do nothing`, [`WL-${randomUUID()}`, locked.id]);
    });
    return this.service.view(orderId, tenantId);
  }

  async stopWaiting(tenantId: string, orderId: string) {
    await (await this.orders.em()).execute(
      'update device_order_waitlist set left_at = now() where order_id = ? and tenant_id = ? and left_at is null', [orderId, tenantId]);
    return this.service.view(orderId, tenantId);
  }

  /** An applicant who chose to wait for models that were out of stock at sign-up. */
  async joinApplication(tx: OrderTx, entry: { applicationId: string; tenantId: string | null; catalogId: string; quantity: number; email: string; organisation: string }) {
    await tx.execute(`insert into device_order_waitlist (id, tenant_id, application_id, catalog_id, quantity, email, organisation)
      values (?,?,?,?,?,?,?) on conflict do nothing`,
    [`WL-${randomUUID()}`, entry.tenantId, entry.applicationId, entry.catalogId, entry.quantity, entry.email, entry.organisation]);
  }

  /**
   * Tells waiting customers whose whole quantity now fits, in joining order. Live reservations and
   * customers told in the last day count against what is free; anyone who does not fit is skipped
   * and keeps their place for the next pass. A customer told before is told again once their day
   * of first call is over and units came in or were freed after that notice.
   */
  async notifyDue() {
    const em = await this.orders.em();
    const models = await em.execute<{ catalog_id: string; manufacturer: string; model: string }[]>(
      `select distinct w.catalog_id, m.manufacturer, m.model from device_order_waitlist w join system_device_models m on m.id = w.catalog_id
       where w.left_at is null and m.status = 'supported'`);
    for (const m of models) {
      const told = await this.orders.transaction(async (tx) => {
        await this.orders.lockModel(tx, m.manufacturer, m.model);
        const suppliers = await this.orders.suppliers(tx, m.manufacturer, m.model);
        const rows = await tx.execute<(WaitlistRow & { first_call: boolean; restocked: boolean })[]>(`${ROWS.replace('select w.*,', `select w.*,
            w.notified_at > now() - interval '${NOTICE_PRIORITY_HOURS} hours' first_call,
            exists (select 1 from (${FREE_UNITS}) f join fleet_devices d on d.id = f.id
              where greatest(d.created_at, d.updated_at) > w.notified_at) restocked,`)}
          where w.catalog_id = ? and w.left_at is null order by w.joined_at, w.id for update of w`,
        [SYSTEM_TENANT_ID, m.manufacturer, m.model, m.catalog_id]);
        const demands: Demand[] = [...await this.orders.heldDemands(tx, m.catalog_id),
          ...rows.filter((r) => r.first_call).map((r) => ({ place: r.place_state, quantity: r.quantity }))];
        const due: WaitlistRow[] = [];
        // While a paid order of theirs waits for the model, the customer's own entry is not told to pay for the same units.
        const paidWaits = new Set(rows.filter((r) => r.order_id).map((r) => r.tenant_id));
        const askable = rows.filter((r) => r.order_id || !paidWaits.has(r.tenant_id));
        for (const row of askable.filter((r) => !r.notified_at || (!r.first_call && r.restocked))) {
          if (availableAt(suppliers, demands, row.place_state) < row.quantity) continue;
          demands.push({ place: row.place_state, quantity: row.quantity });
          due.push(row);
          await tx.execute('update device_order_waitlist set notified_at = now() where id = ?', [row.id]);
        }
        return due;
      });
      for (const row of told) await this.tell(row).catch((e: unknown) => this.logger.warn(`waitlist_notice_failed:${row.id}:${errorMessage(e)}`));
    }
  }

  private async tell(row: WaitlistRow) {
    const what = `${row.quantity} ${row.manufacturer} ${row.model}`;
    const next = row.application_id ? 'Open your FleetPro application and pay to order them.' : `Sign in to FleetPro and pay to order them: ${this.config.app.tenantAppUrl}`;
    await this.notices?.notify({
      tenantId: row.tenant_id ?? SYSTEM_TENANT_ID, notificationType: 'device_order_stock_available', channel: 'email', recipient: row.email,
      content: row.order_id
        ? `${row.manufacturer} ${row.model} is available\n\nThe ${what} you were waiting for are back in stock. Your order ${row.order_id} is already paid: `
          + `sign in to FleetPro and choose them on the order, with nothing more to pay. Nothing is held for you, so choose soon: ${this.config.app.tenantAppUrl}`
        : `${row.manufacturer} ${row.model} is available\n\nThe ${what} you were waiting for can be ordered now. Nothing is held for you: `
          + `the first customer to pay gets the units. ${next}`,
    });
    if (!row.tenant_id || !this.bus) return;
    const envelope = {
      id: randomUUID(), type: STOCK_AVAILABLE_EVENT, version: 1, occurred_at: new Date().toISOString(), tenant_id: row.tenant_id,
      data: { waitlist_id: row.id, model_id: row.catalog_id, manufacturer: row.manufacturer, model: row.model, quantity: row.quantity },
    };
    const secret = this.config.eventSigningSecret;
    await this.bus.publish(`tm.${row.tenant_id}.${STOCK_AVAILABLE_EVENT}`, secret ? signNotification(secret, envelope) : envelope);
  }

  private rows(where: string, params: unknown[]) {
    return this.orders.em().then((em) => em.execute<WaitlistRow[]>(`${ROWS} where ${where} order by w.joined_at, w.id`, params));
  }

  private present(r: WaitlistRow) {
    return {
      id: r.id, modelId: r.catalog_id, manufacturer: r.manufacturer, model: r.model, quantity: r.quantity,
      pickup: r.pickup_location_id ? { id: r.pickup_location_id, name: r.pickup_name, state: r.place_state } : null,
      joinedAt: r.joined_at, notifiedAt: r.notified_at,
    };
  }
}
