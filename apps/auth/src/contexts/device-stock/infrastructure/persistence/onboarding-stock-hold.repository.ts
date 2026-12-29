import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { activeStockModelsSql } from './device-request-stock.sql';
import type { OnboardingStockModel, OriginalStockRequest } from '../../domain/onboarding-stock-alternatives';
import type { PaidStockLine } from '../../domain/onboarding-stock-holds';
import { SignupDeviceOrders } from '../../../device-orders/application/signup-device-orders';

type Orm = Awaited<ReturnType<typeof getAuthOrm>>;
export type HoldTx = ReturnType<Orm['em']['fork']>;

export type ApplicationHold = {
  requestId: string; modelId: string; manufacturer: string; model: string; quantity: number;
  heldAt: Date | null; available: number;
};
export type AdminHold = ApplicationHold & {
  applicationId: string; reference: string; organisation: string; stage: string;
};
export type Shortfall = {
  id: string; applicationId: string; paymentReference: string; requestId: string; modelId: string;
  manufacturer: string; model: string; paid: number; short: number;
  status: 'open' | 'waitlist' | 'refund_pending' | 'refunded' | 'resolved'; refundKobo: number | null;
  notifiedAt: Date | null; createdAt: Date;
};
export type AllocationResult = { fresh: boolean; allocated: number; shortfalls: Shortfall[]; modelIds: string[] };
export type DropCandidate = { applicationId: string; modelId: string; manufacturer: string; model: string; need: number; notified: boolean; requestIds: string[] };

const UNPAID = `not exists (select 1 from onboarding_payments p where p.application_id = a.id and p.status = 'paid')
  and a.status <> 'rejected'`;

const SHORTFALLS = `select s.id, s.application_id "applicationId", s.payment_reference "paymentReference", s.request_id "requestId",
  s.model_id "modelId", m.manufacturer, m.model, s.paid, s.short, s.status, s.refund_kobo "refundKobo",
  s.notified_at "notifiedAt", s.created_at "createdAt"
  from onboarding_stock_shortfalls s join system_device_models m on m.id = s.model_id`;

/**
 * Soft holds live only in auth: a row per picked request, never a claim on a
 * device. Units are claimed once, at payment confirmation, by a conditional
 * update on free rows locked with skip locked, so two confirmations can never
 * take the same unit; the unique index on live offer units backs that up.
 */
@Injectable()
export class OnboardingStockHoldRepository {
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Optional() @Inject(SignupDeviceOrders) private readonly orders?: SignupDeviceOrders,
  ) {}

  get enabled() { return this.config.persistence.backend === 'mikro-orm'; }

  private async em() {
    return (await getAuthOrm(this.config.db)).em.fork();
  }

  async transaction<T>(lockKey: string, fn: (tx: HoldTx) => Promise<T>): Promise<T> {
    return (await this.em()).transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`onboarding-stock:${lockKey}`]);
      return fn(tx);
    });
  }

  async upsertHold(requestId: string, applicationId: string, modelId: string, quantity: number) {
    if (!this.enabled) return;
    await (await this.em()).execute(`insert into onboarding_stock_holds (request_id, application_id, model_id, quantity, held_at)
      values (?, ?, ?, ?, now()) on conflict (request_id) do update set model_id = excluded.model_id,
      quantity = excluded.quantity, held_at = now(), drop_notified_at = null`, [requestId, applicationId, modelId, quantity]);
  }

  async removeHold(requestId: string) {
    if (!this.enabled) return;
    await (await this.em()).execute('delete from onboarding_stock_holds where request_id = ?', [requestId]);
  }

  /** Offers already made against a request; editing it would orphan them. */
  async hasLiveOffers(requestId: string): Promise<boolean> {
    if (!this.enabled) return false;
    const [row] = await (await this.em()).execute<{ live: boolean }[]>(`select exists (select 1 from device_stock_offers o
      join device_stock_waitlist r on r.id = o.request_id where (r.id = ? or r.replaces_request_id = ?) and o.state <> 'cancelled') live`,
    [requestId, requestId]);
    return row?.live === true;
  }

  /** Keeps the approval-time waitlist row in step with an edited request, which the payment gate reads. */
  async syncWaitlistRow(requestId: string) {
    if (!this.enabled) return;
    await (await this.em()).execute(`insert into device_stock_waitlist (id, tenant_id, application_id, reference, organisation, email, catalog_id, requested)
      select r.id, a.tenant_id, a.id, a.reference, a.organization_name,
        case when a.billing_email_verified_at is not null and a.billing_email is not null then a.billing_email else a.business_email end,
        r.device_model_id, r.quantity
      from onboarding_device_requests r join onboarding_applications a on a.id = r.application_id
      where r.id = ? and a.tenant_id is not null and r.device_model_id is not null
      on conflict (id) do update set catalog_id = excluded.catalog_id, requested = excluded.requested`, [requestId]);
  }

  async removeWaitlistRow(requestId: string) {
    if (!this.enabled) return;
    await (await this.em()).transactional(async (tx) => {
      await tx.execute('delete from device_stock_email where request_id = ? and offer_id is null', [requestId]);
      await tx.execute('delete from device_stock_waitlist w where w.id = ? and not exists (select 1 from device_stock_offers o where o.request_id = w.id)', [requestId]);
    });
  }

  async freeStock(tx?: HoldTx): Promise<OnboardingStockModel[]> {
    return (tx ?? await this.em()).execute<OnboardingStockModel[]>(activeStockModelsSql, [SYSTEM_TENANT_ID]);
  }

  async applicationHolds(applicationId: string): Promise<ApplicationHold[]> {
    if (!this.enabled) return [];
    const em = await this.em();
    const [rows, stock] = await Promise.all([
      em.execute<Omit<ApplicationHold, 'available'>[]>(`select r.id "requestId", r.device_model_id "modelId", m.manufacturer, m.model,
        r.quantity, h.held_at "heldAt" from onboarding_device_requests r join system_device_models m on m.id = r.device_model_id
        left join onboarding_stock_holds h on h.request_id = r.id where r.application_id = ? order by r.created_at, r.id`, [applicationId]),
      this.freeStock(em),
    ]);
    const available = new Map(stock.map((s) => [s.modelId, Number(s.available)]));
    return rows.map((row) => ({ ...row, quantity: Number(row.quantity), available: available.get(row.modelId) ?? 0 }));
  }

  async unpaidHolds(): Promise<AdminHold[]> {
    if (!this.enabled) return [];
    const em = await this.em();
    const [rows, stock] = await Promise.all([
      em.execute<Omit<AdminHold, 'available'>[]>(`select h.request_id "requestId", h.model_id "modelId", m.manufacturer, m.model,
        h.quantity, h.held_at "heldAt", a.id "applicationId", a.reference, a.organization_name organisation, a.stage
        from onboarding_stock_holds h join onboarding_applications a on a.id = h.application_id
        join system_device_models m on m.id = h.model_id where ${UNPAID} order by h.held_at, h.request_id limit 500`),
      this.freeStock(em),
    ]);
    const available = new Map(stock.map((s) => [s.modelId, Number(s.available)]));
    return rows.map((row) => ({ ...row, quantity: Number(row.quantity), available: available.get(row.modelId) ?? 0 }));
  }

  /** Free units of the model, oldest first, moved to stock-offer hold in one statement. */
  async claim(tx: HoldTx, modelId: string, quantity: number): Promise<string[]> {
    if (quantity < 1) return [];
    const rows = await tx.execute<{ id: string }[]>(`with picked as (
        select d.id from fleet_devices d join system_device_models m on m.id = ? and m.status = 'supported'
          and lower(trim(d.manufacturer)) = lower(trim(m.manufacturer)) and lower(trim(d.model)) = lower(trim(m.model))
        where d.tenant_id = ? and d.vehicle_id is null and d.hold_cause is null
          and d.lifecycle_status not in ('faulty', 'suspended', 'decommissioned')
        order by d.created_at, d.id limit ? for update of d skip locked)
      update fleet_devices d set hold_cause = 'stock_offer', held_at = now() from picked
      where d.id = picked.id and d.hold_cause is null returning d.id`, [modelId, SYSTEM_TENANT_ID, quantity]);
    return rows.map((row) => row.id);
  }

  private async waitlistRow(tx: HoldTx, applicationId: string, line: PaidStockLine): Promise<string> {
    const [original] = await tx.execute<{ id: string }[]>('select id from device_stock_waitlist where id = ?', [line.requestId]);
    if (!original) {
      await tx.execute(`insert into device_stock_waitlist (id, tenant_id, application_id, reference, organisation, email, catalog_id, requested)
        select r.id, a.tenant_id, a.id, a.reference, a.organization_name,
          case when a.billing_email_verified_at is not null and a.billing_email is not null then a.billing_email else a.business_email end,
          r.device_model_id, r.quantity
        from onboarding_device_requests r join onboarding_applications a on a.id = r.application_id
        where r.id = ? and a.id = ? and a.tenant_id is not null and r.device_model_id is not null on conflict (id) do nothing`,
      [line.requestId, applicationId]);
    }
    if (!line.replacement) return line.requestId;
    const [existing] = await tx.execute<{ id: string }[]>(`select id from device_stock_waitlist
      where replaces_request_id = ? and catalog_id = ? and application_id = ? order by id limit 1`, [line.requestId, line.modelId, applicationId]);
    if (existing) {
      await tx.execute('update device_stock_waitlist set requested = requested + ? where id = ?', [line.quantity, existing.id]);
      return existing.id;
    }
    const id = randomUUID();
    await tx.execute(`insert into device_stock_waitlist (id, tenant_id, application_id, reference, organisation, email, catalog_id, requested, replaces_request_id, joined_at)
      select ?, tenant_id, application_id, reference, organisation, email, ?, ?, id, now() from device_stock_waitlist where id = ?`,
    [id, line.modelId, line.quantity, line.requestId]);
    return id;
  }

  private async paidOffer(tx: HoldTx, requestRowId: string, reference: string, deviceIds: string[]) {
    const id = randomUUID();
    await tx.execute(`insert into device_stock_offers (id, request_id, quantity, initial_checkout, state, paid_at, initial_payment_reference)
      values (?, ?, ?, true, 'paid', now(), ?)`, [id, requestRowId, deviceIds.length, reference]);
    await tx.execute(`insert into device_stock_offer_units (offer_id, device_id, state)
      select ?, jsonb_array_elements_text(?::jsonb), 'paid'`, [id, JSON.stringify(deviceIds)]);
  }

  /**
   * Claims and records units for each paid line; each line takes what is left, the rest becomes a shortfall.
   * With device orders on, units come only from what live reservations of other customers leave free.
   */
  async fill(tx: HoldTx, applicationId: string, reference: string, lines: PaidStockLine[]) {
    const claimed: { line: PaidStockLine; got: number }[] = [];
    const orders = this.orders?.enabled ? this.orders : null;
    if (orders) await orders.lockModels(tx, lines.map((l) => l.modelId));
    for (const line of lines) {
      const ids = orders
        ? await orders.take(tx, applicationId, reference, line.modelId, line.quantity)
        : await this.claim(tx, line.modelId, line.quantity);
      if (ids.length) await this.paidOffer(tx, await this.waitlistRow(tx, applicationId, line), reference, ids);
      claimed.push({ line, got: ids.length });
    }
    return claimed;
  }

  /** Runs once per payment reference; a repeat returns what the first run recorded. */
  async allocatePaid(applicationId: string, reference: string, lines: PaidStockLine[]): Promise<AllocationResult> {
    return this.transaction(reference, async (tx) => {
      const [done] = await tx.execute<{ allocated: number; recorded: boolean }[]>(`select
        (select coalesce(sum(quantity), 0)::int from device_stock_offers where initial_payment_reference = ? and state = 'paid') allocated,
        exists (select 1 from device_stock_offers where initial_payment_reference = ?)
          or exists (select 1 from onboarding_stock_shortfalls where payment_reference = ?) recorded`, [reference, reference, reference]);
      if (done?.recorded) {
        return { fresh: false, allocated: done.allocated, shortfalls: await this.shortfallsFor(reference, tx), modelIds: [] };
      }
      const claimed = await this.fill(tx, applicationId, reference, lines);
      if (this.orders?.enabled) {
        const got = new Map<string, number>();
        for (const c of claimed) got.set(c.line.modelId, (got.get(c.line.modelId) ?? 0) + c.got);
        await this.orders.finish(tx, reference, got);
      }
      const owed = new Map<string, { modelId: string; paid: number; short: number }>();
      for (const { line, got } of claimed) {
        const entry = owed.get(line.requestId) ?? { modelId: line.modelId, paid: 0, short: 0 };
        entry.paid += line.quantity;
        entry.short += line.quantity - got;
        owed.set(line.requestId, entry);
      }
      for (const [requestId, entry] of owed) {
        if (entry.short < 1) continue;
        await tx.execute(`insert into onboarding_stock_shortfalls (id, application_id, payment_reference, request_id, model_id, paid, short)
          values (?, ?, ?, ?, coalesce((select device_model_id from onboarding_device_requests where id = ?), ?), ?, ?)
          on conflict (payment_reference, request_id) do nothing`,
        [randomUUID(), applicationId, reference, requestId, requestId, entry.modelId, entry.paid, entry.short]);
      }
      await tx.execute('delete from onboarding_stock_holds where application_id = ?', [applicationId]);
      return {
        fresh: true,
        allocated: claimed.reduce((n, c) => n + c.got, 0),
        shortfalls: await this.shortfallsFor(reference, tx),
        modelIds: [...new Set(claimed.filter((c) => c.got > 0).map((c) => c.line.modelId))],
      };
    });
  }

  async shortfallsFor(reference: string, tx?: HoldTx): Promise<Shortfall[]> {
    return this.normalize(await (tx ?? await this.em()).execute<Shortfall[]>(`${SHORTFALLS} where s.payment_reference = ? and s.short > 0 order by s.created_at, s.id`, [reference]));
  }

  async applicationShortfalls(applicationId: string, tx?: HoldTx): Promise<Shortfall[]> {
    if (!this.enabled) return [];
    return this.normalize(await (tx ?? await this.em()).execute<Shortfall[]>(`${SHORTFALLS} where s.application_id = ? order by s.created_at, s.id`, [applicationId]));
  }

  async requestModels(requestIds: string[], tx?: HoldTx) {
    return (tx ?? await this.em()).execute<Omit<OriginalStockRequest, 'quantity' | 'held' | 'available'>[]>(`select r.id "requestId",
      m.id "modelId", m.manufacturer, m.model, (m.status = 'supported') supported, r.use_case "useCase", m.device_type "deviceType",
      m.supported_features features, m.onboarding_use_cases "allowedUseCases"
      from onboarding_device_requests r join system_device_models m on m.id = r.device_model_id
      where r.id in (select jsonb_array_elements_text(?::jsonb))`, [JSON.stringify(requestIds)]);
  }

  async hasOpenShortfall(applicationId: string): Promise<boolean> {
    if (!this.enabled) return false;
    const [row] = await (await this.em()).execute<{ open: boolean }[]>(
      "select exists (select 1 from onboarding_stock_shortfalls where application_id = ? and status = 'open' and short > 0) open", [applicationId]);
    return row?.open === true;
  }

  /** True when the payment bought no units and everything it paid for is being or has been refunded. */
  async refundingEverything(reference: string): Promise<boolean> {
    if (!this.enabled) return false;
    const [row] = await (await this.em()).execute<{ all: boolean }[]>(`select
      exists (select 1 from onboarding_stock_shortfalls s where s.payment_reference = ?)
      and not exists (select 1 from device_stock_offers o where o.initial_payment_reference = ? and o.state = 'paid')
      and not exists (select 1 from onboarding_stock_shortfalls s where s.payment_reference = ? and s.status not in ('refund_pending', 'refunded')) "all"`,
    [reference, reference, reference]);
    return row?.all === true;
  }

  /** Marks the payment refunded when it bought no units and every shortfall on it went back to the wallet. */
  async voidFullyRefundedPayment(reference: string): Promise<boolean> {
    const rows = await (await this.em()).execute<{ reference: string }[]>(`update onboarding_payments p set status = 'refunded',
        refunded_at = now(), note = 'Refunded to wallet: devices ran out', updated_at = now()
      where p.reference = ? and p.status = 'paid'
        and not exists (select 1 from device_stock_offers o where o.initial_payment_reference = p.reference and o.state = 'paid')
        and exists (select 1 from onboarding_stock_shortfalls s where s.payment_reference = p.reference)
        and not exists (select 1 from onboarding_stock_shortfalls s where s.payment_reference = p.reference and s.status <> 'refunded')
      returning p.reference`, [reference]);
    return rows.length > 0;
  }

  async markShortfallNotified(ids: string[]) {
    if (!ids.length) return;
    await (await this.em()).execute('update onboarding_stock_shortfalls set notified_at = now() where id in (select jsonb_array_elements_text(?::jsonb))', [JSON.stringify(ids)]);
  }

  async setShortfall(tx: HoldTx, id: string, short: number, status: Shortfall['status'], refundKobo: number | null = null) {
    await tx.execute(`update onboarding_stock_shortfalls set short = ?, status = ?, refund_kobo = coalesce(?, refund_kobo),
      resolved_at = case when ? in ('resolved', 'refunded') then now() else resolved_at end where id = ?`, [short, status, refundKobo, status, id]);
  }

  /** The original request row joins the waitlist so staff see it; the paid filler, not a new checkout, serves it. */
  async joinWaitlist(tx: HoldTx, requestId: string) {
    await tx.execute('update device_stock_waitlist set joined_at = coalesce(joined_at, now()) where id = ?', [requestId]);
  }

  async waitingShortfalls(limit = 50): Promise<Shortfall[]> {
    if (!this.enabled) return [];
    return this.normalize(await (await this.em()).execute<Shortfall[]>(`${SHORTFALLS} where s.status in ('waitlist', 'refund_pending') and s.short > 0
      order by s.created_at, s.id limit ?`, [limit]));
  }

  /** Unpaid applicants, other than the payer, whose soft holds on these models now exceed the free stock. */
  async dropCandidates(modelIds: string[], payerApplicationId: string): Promise<DropCandidate[]> {
    if (!modelIds.length) return [];
    const rows = await (await this.em()).execute<(Omit<DropCandidate, 'need' | 'notified'> & { need: number | string; notified: boolean })[]>(`
      select h.application_id "applicationId", h.model_id "modelId", m.manufacturer, m.model,
        sum(h.quantity)::int need, bool_and(h.drop_notified_at is not null) notified, json_agg(h.request_id) "requestIds"
      from onboarding_stock_holds h join onboarding_applications a on a.id = h.application_id
      join system_device_models m on m.id = h.model_id
      where h.model_id in (select jsonb_array_elements_text(?::jsonb)) and h.application_id <> ? and ${UNPAID}
      group by h.application_id, h.model_id, m.manufacturer, m.model`, [JSON.stringify(modelIds), payerApplicationId]);
    return rows.map((row) => ({ ...row, need: Number(row.need) }));
  }

  async markDropNotified(requestIds: string[]) {
    if (!requestIds.length) return;
    await (await this.em()).execute('update onboarding_stock_holds set drop_notified_at = now() where request_id in (select jsonb_array_elements_text(?::jsonb))', [JSON.stringify(requestIds)]);
  }

  private normalize(rows: Shortfall[]): Shortfall[] {
    return rows.map((row) => ({ ...row, paid: Number(row.paid), short: Number(row.short), refundKobo: row.refundKobo == null ? null : Number(row.refundKobo) }));
  }
}
