import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { DEVICE_STOCK_TRANSACTION_LOCK, type DeviceRequestStockInput } from '@shared/devices';
import { activeStockModelsSql, reviewDeviceRequestStock } from './device-request-stock.sql';
import { tableExists } from '@shared/db';
import { ACTIVE_JOB_STATUSES, type InstallationTimeSlot } from '@auth/installation/domain/installation-order';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { OnboardingPaymentRecord } from '@auth/onboarding/infrastructure/persistence/onboarding-orm';
import type { StoredOnboardingPayment } from '@auth/onboarding/domain/onboarding-payment.repository';
import { freePlatformStockSql } from './free-platform-stock.sql';
import { FleetSyncRetries } from '@auth/fleet-sync/infrastructure/fleet-sync-retries';
import type { FleetSyncCall } from '@auth/fleet-sync/domain/fleet-sync-call';
import { FLEET_STOCK_PORT, type FleetStockPort } from '../../domain/fleet-stock.port';
import { FLEET_SETUP_REQUEST_PORT, type FleetSetupRequestPort } from '../../domain/fleet-setup-request.port';
import { reviewOnboardingStock, type OnboardingStockModel, type OriginalStockRequest, type StockSelection } from '../../domain/onboarding-stock-alternatives';

type Orm = Awaited<ReturnType<typeof getAuthOrm>>;
export type StockTx = ReturnType<Orm['em']['fork']>;
export type WaitlistRow = {
  id: string; tenant_id: string; application_id: string | null; reference: string; organisation: string; email: string;
  catalog_id: string; replaces_request_id: string | null; manufacturer: string; model: string; requested: number; joined_at: Date | null; opted_out_at: Date | null;
  offered: number; paid: number; assigned: number; ready: number; fallback_ready: number; waiting: number; replaced: number;
  email_status: 'Pending' | 'Queued' | 'Sent' | 'Failed' | null; payment_pending: boolean;
  /** Partners with an approved model of this catalog entry. */
  partners?: { id: string; companyName: string }[];
  /** The partner whose units are held, paid or assigned to this request (most units). */
  supplier?: { id: string; companyName: string } | null;
};
export type WaitlistInput = Pick<WaitlistRow, 'id' | 'tenant_id' | 'application_id' | 'reference' | 'organisation' | 'email' | 'catalog_id' | 'requested'> & { requested_at?: Date; replaces_request_id?: string };
export type StockOffer = {
  id: string; request_id: string; quantity: number; initial_checkout: boolean; state: 'held' | 'paid' | 'cancelled';
  amount_kobo: string | number | null; created_at: Date; paid_at: Date | null;
  email_status: 'Pending' | 'Queued' | 'Sent' | 'Failed' | null; email_error: string | null;
};
export type StockJobNotice = {
  id: string; installer_id: string; notice_key: string; order_number: string; scheduled_date: Date | string;
  time_slot: InstallationTimeSlot; email: string; phone_number: string;
  stock_email_notice_key: string | null; stock_sms_notice_key: string | null;
};
export type StockPayment = {
  reference: string; offer_id: string; provider: string; amount_kobo: string | number; authorization_url: string | null;
  state: 'starting' | 'pending' | 'failed' | 'paid' | 'review';
};
const ROWS = `select r.*, m.manufacturer, m.model,
  coalesce(q.offered,0)::int as offered, coalesce(q.paid,0)::int as paid,
  coalesce(q.assigned,0)::int as assigned, coalesce(q.ready,0)::int as ready, coalesce(q.fallback_ready,0)::int as fallback_ready, coalesce(repl.quantity,0)::int as replaced,
  case when r.opted_out_at is null then greatest(r.requested - coalesce(q.offered,0) - coalesce(q.paid,0) - coalesce(repl.quantity,0),0)::int else 0 end as waiting,
  (select case when bool_or(e.state = 'Failed') then 'Failed' when bool_or(e.state = 'Pending') then 'Pending' when bool_or(e.state = 'Queued') then 'Queued' else min(e.state) end
    from device_stock_email e left join device_stock_offers o on o.id=e.offer_id where e.request_id=r.id and coalesce(o.state,'held')<>'cancelled') as email_status,
  exists(select 1 from device_stock_offer_payments p join device_stock_offers o on o.id=p.offer_id
    where o.request_id=r.id and o.state='held' and p.state in ('starting','pending')) as payment_pending,
  (select coalesce(json_agg(json_build_object('id', x.id, 'companyName', x.company_name) order by x.company_name), '[]'::json)
    from (select distinct dp.id, dp.company_name from device_partner_models pm join device_partners dp on dp.id=pm.partner_id
      where pm.catalog_id::text=r.catalog_id and pm.status='approved') x) as partners,
  (select json_build_object('id', dp.id, 'companyName', dp.company_name)
    from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id and u.state in ('held','paid','assigned')
    join fleet_devices d on d.id=u.device_id join device_partner_restocks pr on pr.imei=d.imei and pr.status='approved'
    join device_partners dp on dp.id=pr.partner_id
    where o.request_id=r.id group by dp.id, dp.company_name order by count(*) desc, dp.id limit 1) as supplier
  from device_stock_waitlist r join system_device_models m on m.id=r.catalog_id
  left join lateral (select count(*) filter(where u.state='held') offered,
    count(*) filter(where u.state in ('paid','assigned')) paid,
    count(*) filter(where u.state='paid') ready,
    count(*) filter(where u.state='paid' and u.auto_assignment_failed_at is not null) fallback_ready, count(*) filter(where u.state='assigned') assigned
    from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id where o.request_id=r.id) q on true
  left join lateral (select count(*) quantity from device_stock_waitlist substitute
    join device_stock_offers o on o.request_id=substitute.id
    join device_stock_offer_units u on u.offer_id=o.id and u.state in ('held','paid','assigned')
    where substitute.replaces_request_id=r.id and (o.initial_checkout or substitute.application_id is null)) repl on true`;

@Injectable()
export class DeviceStockWaitlistRepository {
  private readonly logger = new Logger(DeviceStockWaitlistRepository.name);
  // Fleet commits holds and releases on its own; each transaction records what it asked for.
  private readonly fleetChanges = new WeakMap<StockTx, { held: string[]; released: string[]; after: FleetSyncCall[] }>();
  constructor(
    @Inject(AppConfigService) private readonly config: AppConfigService,
    @Inject(FLEET_STOCK_PORT) private readonly fleet: FleetStockPort,
    @Inject(FLEET_SETUP_REQUEST_PORT) readonly setupRequests: FleetSetupRequestPort,
    @Inject(FleetSyncRetries) private readonly sync: FleetSyncRetries,
  ) {}
  get enabled() { return this.config.persistence.backend === 'mikro-orm'; }

  private async em() {
    if (!this.enabled) throw new ServiceUnavailableException('Persistent inventory is not configured');
    return (await getAuthOrm(this.config.db)).em.fork();
  }
  async atomic<T>(fn: (tx: StockTx) => Promise<T>): Promise<T> {
    const changes = { held: [] as string[], released: [] as string[], after: [] as FleetSyncCall[] };
    const result = await (await this.em()).transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(?)', [DEVICE_STOCK_TRANSACTION_LOCK]);
      this.fleetChanges.set(tx, changes);
      return fn(tx);
    }).catch(async (error: unknown) => {
      // The offers that would own these holds rolled back.
      await this.sync.run({ kind: 'release-units', deviceIds: changes.held });
      throw error;
    });
    if (changes.released.length) {
      // Released only once the offers are committed as released, then offered to the next request in line.
      await this.sync.run({ kind: 'release-units', deviceIds: changes.released });
      await this.atomic(tx => this.allocate(tx)).catch(e => this.logger.warn(`stock_allocation_retry:${String(e)}`));
    }
    for (const call of changes.after) await this.sync.run(call);
    return result;
  }
  /** Serialises one applicant's checkout without taking the shared stock lock. */
  async perApplication<T>(applicationId: string, fn: (tx: StockTx) => Promise<T>): Promise<T> {
    return (await this.em()).transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`onboarding-stock:${applicationId}`]);
      return fn(tx);
    });
  }
  /** Sent once the transaction commits; a failure is queued for retry, not thrown, because the commit already stands. */
  afterCommit(tx: StockTx, call: FleetSyncCall) {
    this.changes(tx).after.push(call);
  }
  private changes(tx: StockTx) {
    const changes = this.fleetChanges.get(tx);
    if (!changes) throw new Error('Stock holds must run inside atomic()');
    return changes;
  }
  async row(id: string, tx?: StockTx) {
    const [r] = await (tx ?? await this.em()).execute<WaitlistRow[]>(ROWS + ' where r.id=?', [id]);
    if (!r) throw new NotFoundException('Stock request not found');
    return r;
  }
  async list() {
    return (await this.em()).execute<WaitlistRow[]>(ROWS + ' where r.joined_at is not null order by r.joined_at, r.id');
  }
  async forApplication(id: string, tx?: StockTx) {
    if (!this.enabled) return [];
    return (tx ?? await this.em()).execute<WaitlistRow[]>(ROWS + ' where r.application_id=? order by r.id', [id]);
  }
  /** Fleet's request submission records the stock mix the customer agreed to. A repeat replaces it. */
  async recordReview(review: { requestId: string; modelId: string; mix: unknown[]; waitForRemainder: boolean }) {
    await (await this.em()).execute(`insert into device_setup_stock_reviews(request_id,model_id,reviewed_mix,wait_for_remainder)
      values (?,?,?::jsonb,?) on conflict (request_id) do update set model_id=excluded.model_id,
      reviewed_mix=excluded.reviewed_mix,wait_for_remainder=excluded.wait_for_remainder`,
      [review.requestId, review.modelId, JSON.stringify(review.mix), review.waitForRemainder]);
  }
  /** A setup request's stock against free platform units, with alternatives; fleet asks for it before saving. */
  async reviewDeviceRequest(input: DeviceRequestStockInput) {
    return reviewDeviceRequestStock(await this.em(), SYSTEM_TENANT_ID, input);
  }
  async managed(id: string) {
    if (!this.enabled) return false;
    const [row] = await (await this.em()).execute<{ id: string }[]>('select id from device_stock_waitlist where id=?', [id]);
    return !!row;
  }
  async validHeldQuantity(offerId: string, tx: StockTx) {
    const [row] = await tx.execute<{ total: number }[]>(`select count(*)::int total
      from device_stock_offers o join device_stock_waitlist r on r.id=o.request_id
      join system_device_models m on m.id=r.catalog_id join device_stock_offer_units u on u.offer_id=o.id
      join fleet_devices d on d.id=u.device_id
      where o.id=? and o.state='held' and u.state='held' and m.status='supported'
        and lower(trim(d.manufacturer))=lower(trim(m.manufacturer)) and lower(trim(d.model))=lower(trim(m.model))
        and d.tenant_id=? and d.vehicle_id is null and d.hold_cause='stock_offer'
        and d.lifecycle_status not in ('faulty','suspended','decommissioned')`, [offerId, SYSTEM_TENANT_ID]);
    return row?.total ?? 0;
  }
  async setupPaidUnitsReady(id: string) {
    const [counts] = await (await this.em()).execute<{ paid: number; pending: number }[]>(`
      select count(*) filter(where u.state in ('paid','assigned'))::int paid,
        count(*) filter(where u.state='paid')::int pending
      from device_stock_waitlist r join device_stock_offers o on o.request_id=r.id
      join device_stock_offer_units u on u.offer_id=o.id
      where r.application_id is null and (r.id=? or r.replaces_request_id=?)`, [id, id]);
    return (counts?.paid ?? 0) > 0 && counts?.pending === 0;
  }
  async offers(id: string, tx?: StockTx) {
    return (tx ?? await this.em()).execute<StockOffer[]>(`select o.*, e.state as email_status,e.last_error as email_error
      from device_stock_offers o left join device_stock_email e on e.offer_id=o.id where o.request_id=? order by o.created_at,o.id`, [id]);
  }
  async paidUnits(id: string) {
    return (await this.em()).execute<{ id: string; imei: string; offerId: string }[]>(`select d.id,d.imei,o.id as "offerId" from
      device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id
      join fleet_devices d on d.id=u.device_id where o.request_id=? and o.state='paid' and u.state='paid' and u.auto_assignment_failed_at is not null and d.tenant_id=?
      and exists (select 1 from device_stock_waitlist r join system_device_models m on m.id=r.catalog_id
        where r.id=o.request_id and lower(trim(d.manufacturer))=lower(trim(m.manufacturer)) and lower(trim(d.model))=lower(trim(m.model)))
      and d.hold_cause='stock_offer' and d.vehicle_id is null
      and d.lifecycle_status not in ('faulty','suspended','decommissioned') order by d.imei`, [id, SYSTEM_TENANT_ID]);
  }
  async insert(input: WaitlistInput, joined: boolean, tx: StockTx) {
    await tx.execute(`insert into device_stock_waitlist
      (id,tenant_id,application_id,reference,organisation,email,catalog_id,requested,joined_at,replaces_request_id)
      values(?,?,?,?,?,?,?,?,case when ? then coalesce(?::timestamptz,now()) else null end,?) on conflict(id) do nothing`,
      [input.id, input.tenant_id, input.application_id, input.reference, input.organisation, input.email, input.catalog_id, input.requested, joined, input.requested_at ?? null, input.replaces_request_id ?? null]);
  }
  async join(row: WaitlistRow, tx: StockTx) {
    if (row.opted_out_at) throw new ConflictException('This request was opted out');
    await tx.execute('update device_stock_waitlist set joined_at=coalesce(joined_at,now()) where id=?', [row.id]);
    if (row.waiting > 0) await this.enqueue(row.id, null, tx);
  }
  private async enqueue(requestId: string, offerId: string | null, tx: StockTx) {
    await tx.execute(`insert into device_stock_email (id,request_id,offer_id,kind) values(?,?,?,?)
      on conflict (id) do nothing`, [offerId ? `offer:${offerId}` : `joined:${requestId}`, requestId, offerId, offerId ? 'offer' : 'joined']);
  }
  /**
   * The free units a hold may take, best first: the ready partner (active, KYC
   * verified, model approved, a verified installer in the request's state) with
   * the most free units, then other ready partners, then unpartnered stock.
   */
  private async holdableImeis(row: WaitlistRow, tx: StockTx, limit: number): Promise<string[]> {
    const rows = await tx.execute<{ imei: string }[]>(`
      with place as (select p.state from fleet_device_setup_requests f join pickup_locations p on p.id = f.pickup_location_id
          where ? and f.id = ?
          union all select a.state from onboarding_applications a where a.id = ?),
        free as (select d.imei, d.created_at, r.partner_id from fleet_devices d
          left join device_partner_restocks r on r.imei = d.imei and r.status = 'approved'
          where ${freePlatformStockSql('d')} and lower(trim(d.manufacturer)) = lower(?) and lower(trim(d.model)) = lower(?)
            and exists(select 1 from system_device_models where id = ? and status = 'supported')),
        ready as (select p.id from device_partners p where p.status = 'active'
          and exists(select 1 from kyc_records k where k.subject_type = 'partner' and k.subject_id = p.id::text and k.status = 'verified')
          and exists(select 1 from device_partner_models m where m.partner_id = p.id and m.status = 'approved'
            and lower(m.manufacturer) = lower(?) and lower(m.model) = lower(?))
          and exists(select 1 from installers i join kyc_records k on k.subject_type = 'installer' and k.subject_id = i.id::text and k.status = 'verified'
            where i.partner_id = p.id and i.status = 'active'
              and (not exists(select 1 from place) or exists(select 1 from place, unnest(i.service_areas) a where lower(trim(a)) = lower(trim(place.state)))))),
        sized as (select f.partner_id, count(*) n from free f join ready on ready.id = f.partner_id group by f.partner_id)
      select f.imei from free f left join sized s on s.partner_id = f.partner_id
      where f.partner_id is null or s.partner_id is not null
      order by s.n desc nulls last, s.partner_id nulls last, f.created_at, f.imei limit ?`,
      [!row.application_id, row.replaces_request_id ?? row.id, row.application_id, SYSTEM_TENANT_ID, row.manufacturer, row.model, row.catalog_id, row.manufacturer, row.model, limit]);
    return rows.map(r => r.imei);
  }
  async hold(row: WaitlistRow, initial: boolean, tx: StockTx, quantity = row.waiting) {
    if (!quantity || !(await tableExists(tx.getConnection(), 'fleet_devices'))) return 0;
    // Fleet holds oldest first within the list, so it gets only the best units.
    const best = await this.holdableImeis(row, tx, quantity);
    if (!best.length) return 0;
    const units = await this.fleet.holdUnits(row.manufacturer, row.model, best.length, best);
    this.changes(tx).held.push(...units);
    if (!units.length) return 0;
    const id = randomUUID();
    await tx.execute("insert into device_stock_offers(id,request_id,quantity,initial_checkout,state) values(?,?,?,?,'held')",
      [id, row.id, units.length, initial]);
    await tx.execute("insert into device_stock_offer_units(offer_id,device_id,state) select ?,jsonb_array_elements_text(?::jsonb),'held'",
      [id, JSON.stringify(units)]);
    if (!initial) await this.enqueue(row.id, id, tx);
    return units.length;
  }
  async allocate(tx: StockTx) {
    const rows = await tx.execute<WaitlistRow[]>(ROWS + ` where r.joined_at is not null and r.opted_out_at is null
      and r.replaces_request_id is null and not exists(select 1 from device_setup_stock_reviews p where p.request_id=r.id and not p.wait_for_remainder)
      and not exists(select 1 from onboarding_stock_shortfalls s where s.request_id=r.id and s.status='waitlist') and r.requested>coalesce(q.offered,0)+coalesce(q.paid,0)+coalesce(repl.quantity,0) and m.status='supported'
      order by r.joined_at,r.id`);
    for (const row of rows) await this.hold(row, false, tx);
  }
  async reviewInitial(applicationId: string, selections: StockSelection[], transaction?: StockTx) {
    if (!this.enabled) return null;
    const tx = transaction ?? await this.em();
    const existing = await this.forApplication(applicationId, tx);
    if (!existing.some(r => !r.replaces_request_id && !r.opted_out_at)) return null;
    if (!(await tableExists(tx.getConnection(), 'fleet_devices'))) throw new ServiceUnavailableException('Stock could not be checked. Try again.');
    const requests = await tx.execute<OriginalStockRequest[]>(`
      select r.id "requestId",r.catalog_id "modelId",m.manufacturer,m.model,r.requested quantity,
        (m.status='supported') supported, a.use_case "useCase",m.device_type "deviceType",
        m.supported_features features,m.onboarding_use_cases "allowedUseCases",
        (select count(*)::int from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id
          join fleet_devices d on d.id=u.device_id where o.request_id=r.id and o.initial_checkout and u.state='held'
          and d.hold_cause='stock_offer' and d.tenant_id=? and d.vehicle_id is null
          and d.lifecycle_status not in ('faulty','suspended','decommissioned')
          and lower(trim(d.manufacturer))=lower(trim(m.manufacturer)) and lower(trim(d.model))=lower(trim(m.model))) held
      from device_stock_waitlist r join system_device_models m on m.id=r.catalog_id
      join onboarding_device_requests a on a.id=r.id
      where r.application_id=? and r.replaces_request_id is null and r.opted_out_at is null
      order by a.created_at,r.id`, [SYSTEM_TENANT_ID, applicationId]);
    if (!requests.length) return null;
    // A waitlisted applicant pays through the emailed restock checkout, never a second hold.
    const [other] = await tx.execute<{ active: boolean }[]>(`select exists(
      select 1 from device_stock_waitlist r join device_stock_offers o on o.request_id=r.id
      where r.application_id=? and not o.initial_checkout and o.state<>'cancelled') active`, [applicationId]);
    if (other?.active) return null;
    const models = await tx.execute<OnboardingStockModel[]>(activeStockModelsSql, [SYSTEM_TENANT_ID]);
    return reviewOnboardingStock(requests, models, selections);
  }
  async discardInvalidApprovalHolds(applicationId: string, tx: StockTx) {
    if (!(await tableExists(tx.getConnection(), 'fleet_devices'))) return;
    const broken = await tx.execute<{ id: string }[]>(`
      select distinct o.id from device_stock_offers o join device_stock_waitlist r on r.id=o.request_id
      join system_device_models m on m.id=r.catalog_id join device_stock_offer_units u on u.offer_id=o.id
      left join fleet_devices d on d.id=u.device_id where r.application_id=? and o.initial_checkout
      and o.initial_payment_reference is null and o.state='held' and u.state='held'
      and (m.status<>'supported' or d.id is null or d.hold_cause is distinct from 'stock_offer' or d.tenant_id<>?
      or d.vehicle_id is not null or d.lifecycle_status in ('faulty','suspended','decommissioned')
      or lower(trim(d.manufacturer)) is distinct from lower(trim(m.manufacturer))
      or lower(trim(d.model)) is distinct from lower(trim(m.model)))`, [applicationId, SYSTEM_TENANT_ID]);
    if (!broken.length) return;
    const ids = JSON.stringify(broken.map(r => r.id));
    const units = await tx.execute<{ device_id: string }[]>(`update device_stock_offer_units set state='released'
      where offer_id in (select jsonb_array_elements_text(?::jsonb)) and state='held' returning device_id`, [ids]);
    this.clearFleetHolds(units, tx);
    await tx.execute("update device_stock_offers set state='cancelled' where id in (select jsonb_array_elements_text(?::jsonb))", [ids]);
  }
  private clearFleetHolds(units: { device_id: string }[], tx: StockTx) {
    this.changes(tx).released.push(...units.map(u => u.device_id));
  }
  async reserveReviewed(applicationId: string, review: NonNullable<Awaited<ReturnType<DeviceStockWaitlistRepository['reviewInitial']>>>, reference: string, tx: StockTx) {
    for (const line of review.mix) {
      const original = await this.row(line.requestId, tx);
      if (line.replacement) {
        const id = randomUUID();
        await this.insert({
          id, tenant_id: original.tenant_id, application_id: applicationId,
          reference: original.reference, organisation: original.organisation, email: original.email,
          catalog_id: line.modelId, requested: line.quantity, replaces_request_id: original.id
        }, false, tx);
        if (await this.hold(await this.row(id, tx), true, tx, line.quantity) !== line.quantity) throw new ConflictException('Device stock changed. Review your selections before paying.');
      } else {
        const held = (await this.offers(original.id, tx)).filter(o => o.initial_checkout && o.state === 'held').reduce((n, o) => n + o.quantity, 0);
        if (held > line.quantity || (held < line.quantity && await this.hold(original, true, tx, line.quantity - held) !== line.quantity - held)) {
          throw new ConflictException('Device stock changed. Review your selections before paying.');
        }
      }
    }
    const [updated] = await tx.execute<{ total: number }[]>(`with linked as (
      update device_stock_offers o set initial_payment_reference=? from device_stock_waitlist r
      where r.id=o.request_id and r.application_id=? and o.initial_checkout and o.state='held'
      and o.initial_payment_reference is null returning o.quantity) select coalesce(sum(quantity),0)::int total from linked`, [reference, applicationId]);
    if (updated?.total !== review.deviceCount) throw new ConflictException('Device stock changed. Review your selections before paying.');
  }
  async insertReviewedPayment(payment: StoredOnboardingPayment, tx: StockTx) {
    const record = new OnboardingPaymentRecord();
    Object.assign(record, payment);
    tx.persist(record);
    await tx.flush();
  }
  async validateReviewedPayment(reference: string, quantity: number, tx?: StockTx) {
    if (!this.enabled) return false;
    const [row] = await (tx ?? await this.em()).execute<{ total: number }[]>(`
      select count(*)::int total from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id
      join device_stock_waitlist r on r.id=o.request_id join system_device_models m on m.id=r.catalog_id
      join fleet_devices d on d.id=u.device_id where o.initial_payment_reference=? and o.state='held'
      and lower(trim(d.manufacturer))=lower(trim(m.manufacturer)) and lower(trim(d.model))=lower(trim(m.model))
      and u.state='held' and d.hold_cause='stock_offer' and d.tenant_id=? and d.vehicle_id is null
      and d.lifecycle_status not in ('faulty','suspended','decommissioned')`, [reference, SYSTEM_TENANT_ID]);
    return row?.total === quantity;
  }
  async releaseReviewedPayment(reference: string) {
    if (!this.enabled) return;
    await this.atomic(async tx => {
      // Releasing solely on a browser action or clock is unsafe: the provider may still be collecting this charge.
      const units = await tx.execute<{ device_id: string }[]>(`
        update device_stock_offer_units u set state='released' from device_stock_offers o
        where o.id=u.offer_id and o.initial_payment_reference=? and o.state='held' and u.state='held' returning u.device_id`, [reference]);
      this.clearFleetHolds(units, tx);
      await tx.execute("update device_stock_offers set state='cancelled' where initial_payment_reference=? and state='held'", [reference]);
      await this.allocate(tx);
    });
  }
  /** Approval-time holds from before pay-first allocation; units not tied to a started payment go back to stock. */
  async releaseUnpaidApprovalHolds() {
    if (!this.enabled) return;
    const [any] = await (await this.em()).execute<{ found: boolean }[]>(`select exists(select 1 from device_stock_offers o
      where o.initial_checkout and o.state='held' and o.initial_payment_reference is null) found`);
    if (!any?.found) return;
    await this.atomic(async tx => {
      const units = await tx.execute<{ device_id: string }[]>(`update device_stock_offer_units u set state='released'
        from device_stock_offers o where o.id=u.offer_id and o.initial_checkout and o.state='held'
        and o.initial_payment_reference is null and u.state='held' returning u.device_id`);
      this.clearFleetHolds(units, tx);
      await tx.execute("update device_stock_offers set state='cancelled' where initial_checkout and state='held' and initial_payment_reference is null");
    });
  }
  async abandonedCandidates() {
    if (!this.enabled) return [];
    return this.atomic(tx => tx.execute<{ reference: string }[]>(`
      with candidates as (
        select p.reference from onboarding_payments p join device_stock_offers o on o.initial_payment_reference=p.reference and o.state='held'
        where p.status='pending' and p.created_at < now()-interval '30 minutes'
        and (o.initial_checkout_checked_at is null or o.initial_checkout_checked_at < now()-interval '5 minutes')
        group by p.reference order by min(o.initial_checkout_checked_at) nulls first, p.reference limit 10
      ), touched as (
        update device_stock_offers set initial_checkout_checked_at=now() where initial_payment_reference in (select reference from candidates)
        returning initial_payment_reference
      ) select distinct initial_payment_reference reference from touched`));
  }
  async initialCount(applicationId: string, tx?: StockTx) {
    if (!this.enabled) return null;
    const [row] = await (tx ?? await this.em()).execute<{ requested: number; reserved: number }[]>(`select
      (select count(*)::int from device_stock_waitlist where application_id=?) requested,
      count(*) filter(where u.state in ('held','paid','assigned'))::int reserved
      from device_stock_waitlist r join device_stock_offers o on o.request_id=r.id
      join device_stock_offer_units u on u.offer_id=o.id where r.application_id=? and o.initial_checkout`,
      [applicationId, applicationId]);
    return row?.requested ? row.reserved : null;
  }
  async startInitialCheckout<T>(applicationId: string, _quantity: number, recordPayment: (stockBacked?: boolean) => Promise<T>) {
    if (!this.enabled || await this.initialCount(applicationId) === null) return recordPayment();
    // Model-specific orders pay through the reviewed checkout, which records the models being bought.
    throw new ConflictException('Review your available devices before paying.');
  }
  /** Paid reviewed orders whose units were never claimed, for example after an allocation error. */
  async unallocatedPaidReferences() {
    if (!this.enabled) return [];
    const rows = await (await this.em()).execute<{ reference: string }[]>(`select p.reference from onboarding_payments p
      join onboarding_applications a on a.id=p.application_id
      where p.status='paid' and a.stage='payment' and p.reference not like 'DSO-%'
        and (p.order_summary->'deviceLines'->0->>'requestId') is not null
        and not exists(select 1 from device_stock_offers o where o.initial_payment_reference=p.reference)
        and not exists(select 1 from onboarding_stock_shortfalls s where s.payment_reference=p.reference)
      order by p.paid_at limit 20`);
    return rows.map(r => r.reference);
  }
  async markInitialPaid(applicationId: string, quantity: number) {
    if (!this.enabled) return false;
    return this.atomic(async tx => {
      const requests = await this.forApplication(applicationId, tx);
      if (!requests.length) return false;
      const offers = (await Promise.all(requests.map(r => this.offers(r.id, tx)))).flat().filter(o => o.initial_checkout && o.state !== 'cancelled');
      if (offers.reduce((n, o) => n + o.quantity, 0) !== quantity) throw new ConflictException('Confirmed amount does not match the reserved device count');
      for (const offer of offers) await this.markPaid(offer.id, tx);
      for (const r of await this.forApplication(applicationId, tx)) {
        if (!r.replaces_request_id && !r.opted_out_at && (r.waiting || r.paid || r.offered)) await this.join(r, tx);
        if (r.replaces_request_id && r.paid) await tx.execute("update device_stock_waitlist set joined_at=coalesce(joined_at,now()) where id=?", [r.id]);
      }
      return true;
    });
  }
  async markPaid(offerId: string, tx: StockTx) {
    await tx.execute("update device_stock_offers set state='paid',paid_at=now() where id=? and state='held'", [offerId]);
    await tx.execute("update device_stock_offer_units set state='paid' where offer_id=? and state='held'", [offerId]);
  }
  async optOut(id: string) {
    return this.atomic(async tx => {
      const row = await this.row(id, tx);
      if (row.application_id) {
        const [processing] = await tx.execute<{ id: string }[]>(`select p.id from onboarding_payments p
          where p.application_id=? and p.status='pending' and exists (
            select 1 from device_stock_offers o join device_stock_waitlist r on r.id=o.request_id
            where r.application_id=p.application_id and o.initial_checkout and o.state='held'
          ) limit 1`, [row.application_id]);
        if (processing) throw new ConflictException('Your onboarding payment is in progress. Check its status before opting out.');
      }
      // Do not race a live checkout: it could succeed while its units are being released.
      const [started] = await tx.execute<{ reference: string }[]>(`select p.reference from device_stock_offer_payments p
        join device_stock_offers o on o.id=p.offer_id where o.request_id=? and p.state in ('starting','pending') limit 1`, [id]);
      if (started) throw new ConflictException('A payment is in progress. Wait for it to finish before opting out.');
      await tx.execute('update device_stock_waitlist set opted_out_at=coalesce(opted_out_at,now()) where id=?', [id]);
      const units = await tx.execute<{ device_id: string }[]>(`update device_stock_offer_units u set state='released'
        from device_stock_offers o where u.offer_id=o.id and o.request_id=? and u.state='held' returning u.device_id`, [id]);
      this.clearFleetHolds(units, tx);
      await tx.execute("update device_stock_offers set state='cancelled' where request_id=? and state='held'", [id]);
      await this.allocate(tx);
    });
  }
  async pendingAutomaticAssignments() {
    const entries = await (await this.em()).execute<{ request_id: string }[]>(`
      select o.request_id from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id
      where o.state='paid' and u.state='paid' and u.auto_assignment_failed_at is null
      group by o.request_id order by min(o.paid_at),o.request_id limit 100`);
    return entries.map(entry => entry.request_id);
  }

  async autoAssign(id: string) {
    return this.atomic(async tx => {
      const row = await this.row(id, tx);
      const pending = await tx.execute<{ device_id: string }[]>(`
        select u.device_id from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id
        where o.request_id=? and o.state='paid' and u.state='paid' and u.auto_assignment_failed_at is null
        order by u.device_id`, [id]);
      if (!pending.length) return { tenantId: row.tenant_id, moved: [], failed: 0 };
      let moved: string[] = [];
      if (row.tenant_id !== SYSTEM_TENANT_ID) {
        // The savepoint keeps the fallback while discarding the failed transfer's writes.
        try {
          moved = await tx.transactional(savepoint => this.movePaidUnits(row, pending.map(unit => unit.device_id), null, savepoint));
        } catch (error) {
          // Integrity failures (23xxx) go to staff; anything else stays pending for the next tick.
          if (typeof error !== 'object' || error === null || !('code' in error) || !String(error.code).startsWith('23')) throw error;
        }
      }
      const movedIds = new Set(moved);
      const failed = pending.filter(unit => !movedIds.has(unit.device_id)).map(unit => unit.device_id);
      if (failed.length) await tx.execute(`
        update device_stock_offer_units u set auto_assignment_failed_at=now()
        from device_stock_offers o where u.offer_id=o.id and o.request_id=? and o.state='paid'
          and u.state='paid' and u.auto_assignment_failed_at is null
          and u.device_id in (select jsonb_array_elements_text(?::jsonb))`, [id, JSON.stringify(failed)]);
      return { tenantId: row.tenant_id, moved, failed: failed.length };
    });
  }

  async assign(id: string, devices: string[], actorId: string) {
    return this.atomic(async tx => {
      const row = await this.row(id, tx);
      if (!actorId || row.tenant_id === SYSTEM_TENANT_ID) throw new ConflictException('These paid devices cannot be assigned to this tenant');
      const moved = await this.movePaidUnits(row, devices, actorId, tx);
      if (moved.length !== devices.length) throw new ConflictException('Only eligible paid units whose automatic assignment failed can be assigned manually');
      return row.tenant_id;
    });
  }

  private async movePaidUnits(row: WaitlistRow, devices: string[], actorId: string | null, tx: StockTx) {
    // A unit already with the tenant was moved by an earlier attempt whose offer update rolled back.
    const eligible = await tx.execute<{ id: string }[]>(`select d.id from fleet_devices d
      join device_stock_offer_units u on u.device_id=d.id join device_stock_offers o on o.id=u.offer_id
      where d.id in (select jsonb_array_elements_text(?::jsonb)) and o.request_id=? and o.state='paid' and u.state='paid'
      and ((u.auto_assignment_failed_at is not null)=?)
      and lower(trim(d.manufacturer))=lower(trim(?)) and lower(trim(d.model))=lower(trim(?))
      and (d.tenant_id=? or (d.tenant_id=? and d.hold_cause='stock_offer' and d.vehicle_id is null
        and d.lifecycle_status not in ('faulty','suspended','decommissioned')))`,
      [JSON.stringify(devices), row.id, actorId !== null, row.manufacturer, row.model, row.tenant_id, SYSTEM_TENANT_ID]);
    if (actorId !== null && eligible.length !== devices.length) return [];
    const ids = await this.fleet.transferUnits(row.tenant_id, eligible.map(device => device.id));
    if (ids.length) await tx.execute(`update device_stock_offer_units u set state='assigned',assigned_at=now(),assigned_by=?
      from device_stock_offers o where u.offer_id=o.id and o.request_id=? and o.state='paid'
        and u.device_id in (select jsonb_array_elements_text(?::jsonb)) and u.state='paid'`, [actorId ?? SYSTEM_TENANT_ID, row.id, JSON.stringify(ids)]);
    return ids;
  }
  async modelsInInventory() {
    const em = await this.em();
    if (!(await tableExists(em.getConnection(), 'fleet_devices'))) return [];
    return em.execute<{ manufacturer: string; model: string; total: number; available: number }[]>(`
      select min(trim(d.manufacturer)) as manufacturer, min(trim(d.model)) as model,
        count(*)::int as total, count(*) filter (where ${freePlatformStockSql('d')})::int as available
      from fleet_devices d
      where d.tenant_id = ? and d.lifecycle_status <> 'decommissioned'
        and nullif(trim(d.manufacturer), '') is not null and nullif(trim(d.model), '') is not null
      group by lower(trim(d.manufacturer)), lower(trim(d.model))
      order by lower(trim(d.manufacturer)), lower(trim(d.model))`,
      [SYSTEM_TENANT_ID, SYSTEM_TENANT_ID]);
  }
  async stock() {
    const tx = await this.em();
    if (!(await tableExists(tx.getConnection(), 'fleet_devices'))) {
      return tx.execute<{ id: string; manufacturer: string; model: string; available: number; held: number; paid: number }[]>(
        "select id,manufacturer,model,0 available,0 held,0 paid from system_device_models where status='supported' order by manufacturer,model",
      );
    }
    return tx.execute<{ id: string; manufacturer: string; model: string; available: number; held: number; paid: number }[]>(`
      select m.id,m.manufacturer,m.model,
      count(d.id) filter(where d.hold_cause is null)::int available,
      count(d.id) filter(where d.hold_cause='stock_offer' and u.state='held')::int held,
      count(d.id) filter(where d.hold_cause='stock_offer' and u.state='paid')::int paid
      from system_device_models m left join fleet_devices d on lower(trim(d.manufacturer))=lower(trim(m.manufacturer))
        and lower(trim(d.model))=lower(trim(m.model)) and d.tenant_id=? and d.vehicle_id is null
        and d.lifecycle_status not in ('faulty','suspended','decommissioned')
      left join device_stock_offer_units u on u.device_id=d.id and u.state in ('held','paid')
      where m.status='supported' group by m.id,m.manufacturer,m.model order by m.manufacturer,m.model`,
      [SYSTEM_TENANT_ID]);
  }
  /** Stock jobs whose current assignment has not been announced by email or SMS yet. */
  stockJobNotices() {
    return this.atomic(tx => tx.execute<StockJobNotice[]>(`select j.id, j.installer_id, j.order_number, j.scheduled_date, j.time_slot, i.email, i.phone_number,
      j.stock_email_notice_key, j.stock_sms_notice_key, n.notice_key
      from installation_orders j join installers i on i.id = j.installer_id
      cross join lateral (select j.installer_id || ':' || extract(epoch from j.assigned_at)::text notice_key) n
      where j.stock_offer_id is not null and j.status in (?) and j.assigned_at is not null
        and (j.stock_email_notice_key is distinct from n.notice_key or j.stock_sms_notice_key is distinct from n.notice_key)
      order by j.updated_at, j.id limit 30`, [[...ACTIVE_JOB_STATUSES]]));
  }
  /** Only while the job still has the assignment the notice was about. */
  async markStockJobNotice(jobId: string, column: 'stock_email_notice_key' | 'stock_sms_notice_key', noticeKey: string) {
    await this.atomic(tx => tx.execute(`update installation_orders set ${column} = ?
      where id = ? and installer_id || ':' || extract(epoch from assigned_at)::text = ?`, [noticeKey, jobId, noticeKey]));
  }
  /** Pending emails, and failed ones whose exponential backoff has passed, for requests still opted in. */
  dueStockEmails() {
    return this.atomic(tx => tx.execute<{ id: string; request_id: string; offer_id: string | null }[]>(`select e.id,e.request_id,e.offer_id
      from device_stock_email e join device_stock_waitlist r on r.id=e.request_id
      left join device_stock_offers o on o.id=e.offer_id where (e.state='Pending' or (e.state='Failed' and e.attempts < 5
        and e.updated_at < now() - (interval '1 minute' * power(2, e.attempts)))) and r.opted_out_at is null
      and (e.offer_id is null or o.state='held') order by e.updated_at,e.id limit 30`));
  }
  async markStockEmailSent(id: string) {
    await this.atomic(tx => tx.execute("update device_stock_email set state='Sent',sent_at=now(),attempts=attempts+1,last_error=null,updated_at=now() where id=?", [id]));
  }
  async markStockEmailFailed(id: string, error: string) {
    await this.atomic(tx => tx.execute("update device_stock_email set state='Failed',last_error=?,attempts=attempts+1,updated_at=now() where id=?", [error.slice(0, 500), id]));
  }

}
