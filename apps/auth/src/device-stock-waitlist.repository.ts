import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { tableExists } from '@shared/db';
import { getAuthOrm } from '@auth/session/infrastructure/persistence/auth-orm';
import { freePlatformStockSql } from './free-platform-stock.sql';

type Orm = Awaited<ReturnType<typeof getAuthOrm>>;
type Tx = ReturnType<Orm['em']['fork']>;
export type WaitlistRow = {
  id: string; tenant_id: string; application_id: string | null; reference: string; organisation: string; email: string;
  catalog_id: string; manufacturer: string; model: string; requested: number; joined_at: Date | null; opted_out_at: Date | null;
  offered: number; paid: number; assigned: number; ready: number; waiting: number;
  email_status: 'Pending' | 'Sent' | 'Failed' | null; payment_pending: boolean;
};
export type WaitlistInput = Pick<WaitlistRow, 'id'|'tenant_id'|'application_id'|'reference'|'organisation'|'email'|'catalog_id'|'requested'> & { requested_at?: Date };
export type StockOffer = {
  id: string; request_id: string; quantity: number; initial_checkout: boolean; state: 'held'|'paid'|'cancelled';
  amount_kobo: string | number | null; created_at: Date; paid_at: Date | null;
  email_status: 'Pending'|'Sent'|'Failed'|null; email_error: string|null;
};
export type StockPayment = {
  reference: string; offer_id: string; provider: string; amount_kobo: string|number; authorization_url: string|null;
  state: 'starting'|'pending'|'failed'|'paid'|'review';
};
const ROWS = `select r.*, m.manufacturer, m.model,
  coalesce(q.offered,0)::int as offered, coalesce(q.paid,0)::int as paid,
  coalesce(q.assigned,0)::int as assigned, coalesce(q.ready,0)::int as ready,
  case when r.opted_out_at is null then greatest(r.requested - coalesce(q.offered,0) - coalesce(q.paid,0),0)::int else 0 end as waiting,
  (select case when bool_or(e.state = 'Failed') then 'Failed' when bool_or(e.state = 'Pending') then 'Pending' else min(e.state) end
    from device_stock_email e left join device_stock_offers o on o.id=e.offer_id where e.request_id=r.id and coalesce(o.state,'held')<>'cancelled') as email_status,
  exists(select 1 from device_stock_offer_payments p join device_stock_offers o on o.id=p.offer_id
    where o.request_id=r.id and o.state='held' and p.state in ('starting','pending')) as payment_pending
  from device_stock_waitlist r join system_device_models m on m.id=r.catalog_id
  left join lateral (select count(*) filter(where u.state='held') offered,
    count(*) filter(where u.state in ('paid','assigned')) paid,
    count(*) filter(where u.state='paid') ready, count(*) filter(where u.state='assigned') assigned
    from device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id where o.request_id=r.id) q on true`;

@Injectable()
export class DeviceStockWaitlistRepository {
  constructor(@Inject(AppConfigService) private readonly config: AppConfigService) {}
  get enabled() { return this.config.persistence.backend === 'mikro-orm'; }

  private async em() {
    if (!this.enabled) throw new ServiceUnavailableException('Persistent inventory is not configured');
    return (await getAuthOrm(this.config.db)).em.fork();
  }
  async atomic<T>(fn: (tx: Tx) => Promise<T>) {
    return (await this.em()).transactional(async (tx) => {
      await tx.execute('select pg_advisory_xact_lock(?)', [8246113070039]);
      return fn(tx);
    });
  }
  async row(id: string, tx?: Tx) {
    const [r] = await (tx ?? await this.em()).execute<WaitlistRow[]>(ROWS + ' where r.id=?', [id]);
    if (!r) throw new NotFoundException('Stock request not found');
    return r;
  }
  async list() {
    return (await this.em()).execute<WaitlistRow[]>(ROWS + ' where r.joined_at is not null order by r.joined_at, r.id');
  }
  async forApplication(id: string, tx?: Tx) {
    if (!this.enabled) return [];
    return (tx ?? await this.em()).execute<WaitlistRow[]>(ROWS + ' where r.application_id=? order by r.id', [id]);
  }
  async managed(id:string) {
    if(!this.enabled) return false;
    const [row]=await (await this.em()).execute<{id:string}[]>('select id from device_stock_waitlist where id=?',[id]);
    return !!row;
  }
  async offers(id: string, tx?: Tx) {
    return (tx ?? await this.em()).execute<StockOffer[]>(`select o.*, e.state as email_status,e.last_error as email_error
      from device_stock_offers o left join device_stock_email e on e.offer_id=o.id where o.request_id=? order by o.created_at,o.id`, [id]);
  }
  async paidUnits(id: string) {
    return (await this.em()).execute<{id:string;imei:string;offerId:string}[]>(`select d.id,d.imei,o.id as "offerId" from
      device_stock_offers o join device_stock_offer_units u on u.offer_id=o.id
      join fleet_devices d on d.id=u.device_id where o.request_id=? and u.state='paid' and d.tenant_id=?
      and d.hold_cause='stock_offer' and d.vehicle_id is null
      and d.lifecycle_status not in ('faulty','suspended','decommissioned') order by d.imei`, [id, SYSTEM_TENANT_ID]);
  }
  async insert(input: WaitlistInput, joined: boolean, tx: Tx) {
    await tx.execute(`insert into device_stock_waitlist
      (id,tenant_id,application_id,reference,organisation,email,catalog_id,requested,joined_at)
      values(?,?,?,?,?,?,?,?,case when ? then coalesce(?::timestamptz,now()) else null end) on conflict(id) do nothing`,
      [input.id,input.tenant_id,input.application_id,input.reference,input.organisation,input.email,input.catalog_id,input.requested,joined,input.requested_at??null]);
  }
  async join(row: WaitlistRow, tx: Tx) {
    if (row.opted_out_at) throw new ConflictException('This request was opted out');
    await tx.execute('update device_stock_waitlist set joined_at=coalesce(joined_at,now()) where id=?',[row.id]);
    if (row.waiting > 0) await this.enqueue(row.id, null, tx);
  }
  private async enqueue(requestId:string, offerId:string|null, tx:Tx) {
    await tx.execute(`insert into device_stock_email (id,request_id,offer_id,kind) values(?,?,?,?)
      on conflict (id) do nothing`,[offerId ? `offer:${offerId}` : `joined:${requestId}`,requestId,offerId,offerId?'offer':'joined']);
  }
  async hold(row: WaitlistRow, initial: boolean, tx: Tx) {
    if (!row.waiting || !(await tableExists(tx.getConnection(), 'fleet_devices'))) return 0;
    const units = await tx.execute<{id:string}[]>(`with candidate as (
      select d.id from fleet_devices d where ${freePlatformStockSql('d')}
      and lower(trim(d.manufacturer))=lower(?) and lower(trim(d.model))=lower(?)
      order by d.created_at,d.id limit ? for update skip locked
    ) update fleet_devices d set hold_cause='stock_offer',held_at=now(),updated_at=now()
      from candidate where d.id=candidate.id returning d.id`,
    [SYSTEM_TENANT_ID,row.manufacturer,row.model,row.waiting]);
    if (!units.length) return 0;
    const id = randomUUID();
    await tx.execute("insert into device_stock_offers(id,request_id,quantity,initial_checkout,state) values(?,?,?,?,'held')",
      [id,row.id,units.length,initial]);
    await tx.execute("insert into device_stock_offer_units(offer_id,device_id,state) select ?,jsonb_array_elements_text(?::jsonb),'held'",
      [id, JSON.stringify(units.map(u=>u.id))]);
    if (!initial) await this.enqueue(row.id,id,tx);
    return units.length;
  }
  async allocate(tx:Tx) {
    const rows = await tx.execute<WaitlistRow[]>(ROWS + ` where r.joined_at is not null and r.opted_out_at is null
      and r.requested>coalesce(q.offered,0)+coalesce(q.paid,0) and m.status='supported'
      order by r.joined_at,r.id`);
    for (const row of rows) await this.hold(row,false,tx);
  }
  async initialCount(applicationId: string, tx?: Tx) {
    if (!this.enabled) return null;
    const [row] = await (tx ?? await this.em()).execute<{requested:number;reserved:number}[]>(`select
      (select count(*)::int from device_stock_waitlist where application_id=?) requested,
      count(*) filter(where u.state in ('held','paid','assigned'))::int reserved
      from device_stock_waitlist r join device_stock_offers o on o.request_id=r.id
      join device_stock_offer_units u on u.offer_id=o.id where r.application_id=? and o.initial_checkout`,
    [applicationId,applicationId]);
    return row?.requested ? row.reserved : null;
  }
  async startInitialCheckout<T>(applicationId:string,quantity:number,recordPayment:(stockBacked?:boolean)=>Promise<T>) {
    if(!this.enabled || await this.initialCount(applicationId)===null) return recordPayment();
    return this.atomic(async transaction=>{
      if(await this.initialCount(applicationId,transaction)!==quantity) {
        throw new ConflictException('Device stock changed. Refresh the quotation before paying.');
      }
      return recordPayment(true);
    });
  }
  async markInitialPaid(applicationId: string, quantity:number) {
    if (!this.enabled) return false;
    return this.atomic(async tx => {
      const requests = await this.forApplication(applicationId,tx);
      if (!requests.length) return false;
      const offers = (await Promise.all(requests.map(r=>this.offers(r.id,tx)))).flat().filter(o=>o.initial_checkout && o.state!=='cancelled');
      if (offers.reduce((n,o)=>n+o.quantity,0)!==quantity) throw new ConflictException('Confirmed amount does not match the reserved device count');
      for (const offer of offers) await this.markPaid(offer.id,tx);
      return true;
    });
  }
  async markPaid(offerId:string,tx:Tx) {
    await tx.execute("update device_stock_offers set state='paid',paid_at=now() where id=? and state='held'",[offerId]);
    await tx.execute("update device_stock_offer_units set state='paid' where offer_id=? and state='held'",[offerId]);
  }
  async optOut(id:string) {
    return this.atomic(async tx=>{
      const row=await this.row(id,tx);
      if(row.application_id){
        const [processing]=await tx.execute<{id:string}[]>(`select p.id from onboarding_payments p
          where p.application_id=? and p.status='pending' and exists (
            select 1 from device_stock_offers o where o.request_id=? and o.initial_checkout and o.state='held'
          ) limit 1`,[row.application_id,id]);
        if(processing) throw new ConflictException('Your onboarding payment is in progress. Check its status before opting out.');
      }
      // Do not race a live checkout: it could succeed while its units are being released.
      const [started] = await tx.execute<{reference:string}[]>(`select p.reference from device_stock_offer_payments p
        join device_stock_offers o on o.id=p.offer_id where o.request_id=? and p.state in ('starting','pending') limit 1`,[id]);
      if(started) throw new ConflictException('A payment is in progress. Wait for it to finish before opting out.');
      await tx.execute('update device_stock_waitlist set opted_out_at=coalesce(opted_out_at,now()) where id=?',[id]);
      const units = await tx.execute<{device_id:string}[]>(`update device_stock_offer_units u set state='released'
        from device_stock_offers o where u.offer_id=o.id and o.request_id=? and u.state='held' returning u.device_id`,[id]);
      if (units.length) await tx.execute("update fleet_devices set hold_cause=null,held_at=null,updated_at=now() where id in (select jsonb_array_elements_text(?::jsonb)) and tenant_id=? and hold_cause='stock_offer'",[JSON.stringify(units.map(u=>u.device_id)),SYSTEM_TENANT_ID]);
      await tx.execute("update device_stock_offers set state='cancelled' where request_id=? and state='held'",[id]);
      await this.allocate(tx);
    });
  }
  async assign(id:string, devices:string[], actorId:string) {
    return this.atomic(async tx=>{
      const row = await this.row(id,tx);
      const moved = await tx.execute<{id:string}[]>(`update fleet_devices d
        set tenant_id=?,hold_cause=null,held_at=null,assigned_at=now(),updated_at=now(),status='assigned',lifecycle_status='assignable'
        from device_stock_offer_units u join device_stock_offers o on o.id=u.offer_id
        where d.id=u.device_id and d.id in (select jsonb_array_elements_text(?::jsonb)) and o.request_id=? and o.state='paid' and u.state='paid'
          and d.tenant_id=? and d.hold_cause='stock_offer' and d.vehicle_id is null
          and d.lifecycle_status not in ('faulty','suspended','decommissioned') returning d.id`,[row.tenant_id,JSON.stringify(devices),id,SYSTEM_TENANT_ID]);
      if(moved.length!==devices.length) throw new ConflictException('Only available paid units held for this order can be assigned');
      await tx.execute(`update device_stock_offer_units u set state='assigned',assigned_at=now(),assigned_by=?
        from device_stock_offers o where u.offer_id=o.id and o.request_id=? and u.device_id in (select jsonb_array_elements_text(?::jsonb)) and u.state='paid'`,[actorId,id,JSON.stringify(devices)]);
      return row.tenant_id;
    });
  }
  async modelsInInventory() {
    const em = await this.em();
    if (!(await tableExists(em.getConnection(), 'fleet_devices'))) return [];
    return em.execute<{manufacturer:string;model:string;total:number;available:number}[]>(`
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
    const tx=await this.em();
    if (!(await tableExists(tx.getConnection(),'fleet_devices'))) {
      return tx.execute<{id:string;manufacturer:string;model:string;available:number;held:number;paid:number}[]>(
        "select id,manufacturer,model,0 available,0 held,0 paid from system_device_models where status='supported' order by manufacturer,model",
      );
    }
    return tx.execute<{id:string;manufacturer:string;model:string;available:number;held:number;paid:number}[]>(`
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
}
