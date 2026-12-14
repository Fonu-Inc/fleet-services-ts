import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { OnboardingStockHoldRepository } from '@auth/device-stock/infrastructure/persistence/onboarding-stock-hold.repository';
import { dbEnabled, getConfig, getOrm } from './helper';
import { fleetSync, sqlFleetSetupRequests, sqlFleetStock } from './fleet-stock.fake';
import { DeviceStockAssignmentRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-assignment.repository';
import { DeviceStockInventoryRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-inventory.repository';
import { deviceStockServices } from "./device-stock-services.fake";

describe.skipIf(!dbEnabled)('physical stock offers (PostgreSQL)',()=>{
  let orm:Awaited<ReturnType<typeof getOrm>>;
  let repo:DeviceStockWaitlistRepository;
  let service:ReturnType<typeof deviceStockServices>;
  let assignments:DeviceStockAssignmentRepository;
  let inventory:DeviceStockInventoryRepository;
  const key='isolated-waitlist-review-key';
  const initiateCharge=vi.fn(async ({reference}:{reference:string})=>({reference,authorizationUrl:'https://payments.example.test/'+reference}));
  const send=vi.fn(async (_input:unknown)=>{});
  const alert=vi.fn(async (_input:unknown)=>{});
  const settings={db:getConfig(),persistence:{backend:'mikro-orm'},auth:{jwtSecret:key},app:{tenantAppUrl:'http://127.0.0.1:4192'},mail:{transport:'test'}};
  const token=(id:string)=>createHmac('sha256',key).update(`truckmoov/device-stock-offer/v1/${id}`).digest('hex');
  beforeAll(async()=>{
    orm=await getOrm();
    await orm.em.getConnection().execute(`create table if not exists fleet_devices (
      id varchar(64) primary key, imei varchar(64) not null unique, manufacturer varchar(128), model varchar(128), firmware_version varchar(64),
      tenant_id varchar(64) not null, status varchar(32), lifecycle_status varchar(32), vehicle_id varchar(64),
      hold_cause varchar(16), held_at timestamptz, assigned_at timestamptz,
      created_at timestamptz default now(), updated_at timestamptz default now()
    )`);
    await orm.em.getConnection().execute(`create table if not exists fleet_device_setup_requests (
      id varchar(64) primary key, tenant_id varchar(64), status varchar(32), preferred_date varchar(32), vehicle_id varchar(64),
      pickup_location_id varchar(64), updated_at timestamptz, timeline jsonb default '[]'
    )`);
    const sql=(q:string,params?:unknown[])=>orm.em.getConnection().execute(q,params??[]);
    repo=new DeviceStockWaitlistRepository(settings as never,sqlFleetStock(sql),sqlFleetSetupRequests(sql),
      fleetSync(settings,sqlFleetStock(sql),sqlFleetSetupRequests(sql)));
    assignments=new DeviceStockAssignmentRepository(repo,sqlFleetStock(sql));
    inventory=new DeviceStockInventoryRepository(repo);
    service=deviceStockServices(repo,{fleet:sqlFleetStock(sql),config:settings,mailer:{send},
      gateway:{name:'test-payments',isConfigured:()=>true,initiateCharge},
      pricing:{chargesFor:async (_id:string,quantity:number)=>({totalKobo:quantity*8700000}),activateFirstStockPurchase:vi.fn(),recordStockPurchase:vi.fn()},
      alerts:{raise:alert},installations:{autoBindUnits:async()=>[]},onboardingPayments:{findLatestForApplication:async()=>null},
      holds:new OnboardingStockHoldRepository(settings as never)});
  });
  afterAll(async()=>{await orm?.close();});
  const run=async(sql:string,params:unknown[]=[])=>orm.em.getConnection().execute(sql,params);
  async function models() {
    const model='EC33B-'+randomUUID().slice(0,8);
    const id=randomUUID();
    await run("insert into system_device_models(id,manufacturer,model,protocol_type,status,created_by_user_id) values(?,'TrackerKing',?,'tcp','supported','test')",[id,model]);
    return {id,model};
  }
  async function stock(model:string, count:number) {
    const ids=[];
    for(let i=0;i<count;i++){
      const id=randomUUID(),imei=(BigInt('0x'+id.replaceAll('-',''))%10n**15n).toString().padStart(15,'0');
      await run("insert into fleet_devices(id,imei,manufacturer,model,tenant_id,status,lifecycle_status) values(?,?,'TrackerKing',?,?,'active','registered')",[id,imei,model,SYSTEM_TENANT_ID]);
      ids.push(id);
    }
    return ids;
  }
  async function request(catalogId:string,quantity:number,day:number) {
    const id=randomUUID();
    await repo.atomic(async tx=>{
      await repo.insert({id,reference:id.slice(0,8),email:'buyer@example.test',organisation:'Test buyer',
        tenant_id:'test-'+id,application_id:null,catalog_id:catalogId,requested:quantity,requested_at:new Date(Date.UTC(2026,1,day))},true,tx);
      await repo.join(await repo.row(id,tx),tx);
    });
    return id;
  }

  it('lists only physical platform inventory, with unavailable units counted separately', async () => {
    const shelved = await models();
    const catalogOnly = await models();
    const [held, faulty, sold, decommissioned] = await stock(shelved.model, 5);
    await run("update fleet_devices set hold_cause='stock_offer' where id=?", [held]);
    await run("update fleet_devices set lifecycle_status='faulty' where id=?", [faulty]);
    await run("update fleet_devices set tenant_id='customer' where id=?", [sold]);
    await run("update fleet_devices set lifecycle_status='decommissioned' where id=?", [decommissioned]);
    const rows = await inventory.modelsInInventory();
    expect(rows.find(r => r.model === shelved.model)).toEqual({
      manufacturer: 'TrackerKing', model: shelved.model, total: 3, available: 1,
    });
    expect(rows.some(r => r.model === catalogOnly.model)).toBe(false);
  });

  it('offers exact models oldest first, safely holds on concurrent runs, and only assigns paid units',async()=>{
    const a=await models(), b=await models();
    const older=await request(a.id,5,1), newer=await request(a.id,1,2), other=await request(b.id,1,1);
    const ids=await stock(a.model,3);
    await Promise.all([repo.atomic(tx=>repo.allocate(tx)),repo.atomic(tx=>repo.allocate(tx))]);
    expect(await repo.row(older)).toMatchObject({offered:3,waiting:2,ready:0});
    expect(await repo.row(newer)).toMatchObject({offered:0,waiting:1});
    expect(await repo.row(other)).toMatchObject({offered:0,waiting:1});
    expect((await inventory.stock()).find(m=>m.id===a.id)).toMatchObject({available:0,held:3,paid:0});
    expect((await inventory.stock()).find(m=>m.id===b.id)).toMatchObject({available:0,held:0,paid:0});
    await expect(assignments.assign(older,[ids[0]!],'admin')).rejects.toThrow(/paid/);
    await expect(service.offers.customer(older,token(newer))).rejects.toThrow(/not found/);
    await service.sweep.sendPending();
    expect(send.mock.calls.some(([msg])=>(msg as {subject:string}).subject==='Devices are available for your TruckMoov request')).toBe(true);
    const [offer]=(await service.offers.customer(older,token(older))).offers;
    expect(offer).toMatchObject({quantity:3,amountKobo:26100000,state:'held',initialCheckout:false});
    await expect(service.offers.checkout(older,offer!.id,token(older),26000000)).rejects.toThrow(/Review/);
    await service.offers.checkout(older,offer!.id,token(older),26100000);
    const payment=initiateCharge.mock.lastCall![0].reference;
    await service.offers.checkout(older,offer!.id,token(older),26100000);
    expect(initiateCharge).toHaveBeenCalledTimes(1);
    await service.offers.settle(payment,'test-payments',true,{amountKobo:26100000,currency:'NGN'});
    await service.offers.settle(payment,'test-payments',true,{amountKobo:26100000,currency:'NGN'});
    expect(await repo.row(older)).toMatchObject({offered:0,paid:3,ready:3,assigned:0,waiting:2});
    expect((await inventory.stock()).find(m=>m.id===a.id)).toMatchObject({available:0,held:0,paid:3});
    const [held]=await stock(a.model,1);
    await repo.atomic(tx=>repo.allocate(tx));
    await repo.optOut(older);
    expect(await repo.row(older)).toMatchObject({paid:3,ready:3,waiting:0});
    expect(await repo.row(newer)).toMatchObject({offered:1,ready:0});
    await expect(assignments.assign(older,[ids[0]!,held!],'admin')).rejects.toThrow(/paid/);
    expect(await service.waitlist.detail(older)).toMatchObject({manualAssignmentRequired:false,paidUnits:[],status:'Paid, assigning devices'});
    await expect(service.waitlist.assign(older,ids,'admin')).rejects.toThrow(/automatic assignment failed/);
    await Promise.all([service.sweep.assignPending(),service.sweep.assignPending()]);
    expect(await repo.row(older)).toMatchObject({assigned:3,ready:0,fallback_ready:0});
    expect(await service.waitlist.detail(older)).toMatchObject({manualAssignmentRequired:false,paidUnits:[]});
    expect(await run(`select tenant_id from fleet_devices where id in (?,?,?) order by id`,ids))
      .toEqual(ids.map(()=>({tenant_id:'test-'+older})));
    expect((await inventory.stock()).find(m=>m.id===a.id)).toMatchObject({available:0,held:1,paid:0});
  });

  it('exposes a manual fallback only after a paid unit failed auto-assignment',async()=>{
    const a=await models();
    const id=await request(a.id,2,3);
    const [faulty,healthy]=await stock(a.model,2);
    await repo.atomic(tx=>repo.allocate(tx));
    await service.sweep.assignPending();
    expect(await service.waitlist.detail(id)).toMatchObject({manualAssignmentRequired:false,paidUnits:[],status:'Stock offered'});
    const [offer]=await repo.offers(id);
    await repo.atomic(tx=>repo.markPaid(offer!.id,tx));
    await run("update fleet_devices set lifecycle_status='faulty' where id=?",[faulty]);
    await expect(service.waitlist.assign(id,[healthy],'admin')).rejects.toThrow(/automatic assignment failed/);
    await service.sweep.assignPending();
    expect(await repo.row(id)).toMatchObject({assigned:1,ready:1,fallback_ready:1});
    expect(await service.waitlist.detail(id)).toMatchObject({manualAssignmentRequired:true,paidUnits:[],status:'Auto-assignment failed'});
    await expect(service.waitlist.assign(id,[faulty],'admin')).rejects.toThrow(/eligible paid units/);
    await run("update fleet_devices set lifecycle_status='assignable' where id=?",[faulty]);
    expect(await service.waitlist.detail(id)).toMatchObject({manualAssignmentRequired:true,paidUnits:[{id:faulty}]});
    await service.waitlist.assign(id,[faulty],'admin');
    await expect(service.waitlist.assign(id,[faulty],'admin')).rejects.toThrow(/eligible paid units/);
    expect(await service.waitlist.detail(id)).toMatchObject({manualAssignmentRequired:false,paidUnits:[],status:'Fulfilled'});
    expect(await run('select assigned_by from device_stock_offer_units where offer_id=? and device_id=?',[offer!.id,faulty]))
      .toEqual([{assigned_by:'admin'}]);
  });

  it('records a rollback-safe fallback when the database rejects an otherwise eligible paid transfer',async()=>{
    const a=await models();
    const id=await request(a.id,1,3);
    const [device]=await stock(a.model,1);
    await repo.atomic(tx=>repo.allocate(tx));
    const [offer]=await repo.offers(id);
    await repo.atomic(tx=>repo.markPaid(offer!.id,tx));
    // A deterministic integrity error on only this unit models a failed
    // automatic write; its stock reservation must survive the savepoint.
    await run("alter table fleet_devices add constraint test_auto_assignment_conflict check (id <> ? or tenant_id='system')",[device]);
    try {
      await service.sweep.assignPending();
      expect(await service.waitlist.detail(id)).toMatchObject({manualAssignmentRequired:true,paidUnits:[{id:device}]});
      expect(await run('select tenant_id,hold_cause from fleet_devices where id=?',[device]))
        .toEqual([{tenant_id:SYSTEM_TENANT_ID,hold_cause:'stock_offer'}]);
    } finally {
      await run('alter table fleet_devices drop constraint test_auto_assignment_conflict');
    }
    await service.waitlist.assign(id,[device],'admin');
    expect(await service.waitlist.detail(id)).toMatchObject({manualAssignmentRequired:false,status:'Fulfilled'});
  });

  it('holds nothing at approval and prices every picked unit until payment claims them',async()=>{
    const a=await models();
    const app={id:randomUUID(),tenantId:randomUUID(),status:'approved',reference:'APP-STOCK-PARTIAL',
      organizationName:'Onboarding review',businessEmail:'onboarding@example.test'} as never;
    const requestId=randomUUID();
    await stock(a.model,3);
    expect(await service.waitlist.onboardingApproval(app,[{id:requestId,deviceModelId:a.id,quantity:5} as never])).toBe(3);
    expect(await repo.initialCount((app as {id:string}).id)).toBe(0);
    expect(await repo.row(requestId)).toMatchObject({requested:5,offered:0,paid:0,waiting:5});
    expect(await repo.offers(requestId)).toEqual([]);
  });

  it('does not join a zero-stock application until the customer chooses Join waitlist',async()=>{
    const a=await models();
    const app={id:randomUUID(),tenantId:randomUUID(),status:'approved',reference:'APP-STOCK-ZERO',
      organizationName:'Zero-stock review',businessEmail:'zero@example.test'} as never;
    const requestId=randomUUID();
    expect(await service.waitlist.onboardingApproval(app,[{id:requestId,deviceModelId:a.id,quantity:2} as never])).toBe(0);
    expect(await repo.row(requestId)).toMatchObject({joined_at:null,offered:0,waiting:2});
    const [first]=await stock(a.model,1);
    await repo.atomic(tx=>repo.allocate(tx));
    expect(await repo.row(requestId)).toMatchObject({joined_at:null,offered:0});
    expect(await repo.initialCount((app as {id:string}).id)).toBe(0);
    const joined=await service.waitlist.joinApplication(app);
    expect(joined[0]).toMatchObject({offered:1,waiting:1,availableNow:0});
    expect(await repo.paidUnits(requestId)).not.toContainEqual({id:first});
    expect((await repo.offers(requestId))[0]).toMatchObject({initial_checkout:false,state:'held'});
  });

  async function onboardingRequest(catalogId:string,quantity:number) {
    const id=randomUUID(), applicationId=randomUUID();
    await run('insert into onboarding_device_requests(id,application_id,quantity,use_case,device_model_id) values(?,?,?,?,?)',
      [id,applicationId,quantity,'Fleet tracking',catalogId]);
    await repo.atomic(tx=>repo.insert({id,tenant_id:randomUUID(),application_id:applicationId,
      reference:'APP-MIXED',organisation:'Test buyer',email:'mixed@example.test',catalog_id:catalogId,requested:quantity},false,tx));
    return {id,applicationId};
  }

  it('reserves the exact reviewed mix and automatically assigns only its paid substitutes',async()=>{
    const original=await models(), replacement=await models();
    // An explicit use-case restriction limits other catalogue models from earlier tests.
    await run("update system_device_models set supported_features='[\"obd2\"]' where id in (?,?)",[original.id,replacement.id]);
    const app=await onboardingRequest(original.id,6);
    await stock(replacement.model,3);
    const selection=[{requestId:app.id,modelId:replacement.id,quantity:3}];
    const review=await repo.reviewInitial(app.applicationId,selection);
    expect(review?.lines[0]).toMatchObject({originalNow:0,waiting:3,replacements:[{modelId:replacement.id,quantity:3}]});
    const reference=randomUUID();
    await repo.atomic(tx=>repo.reserveReviewed(app.applicationId,review!,reference,tx));
    expect(await repo.validateReviewedPayment(reference,3)).toBe(true);
    expect(await repo.validateReviewedPayment(reference,2)).toBe(false);
    const held=await repo.forApplication(app.applicationId);
    const substitute=held.find(row=>row.replaces_request_id===app.id)!;
    expect(await repo.row(app.id)).toMatchObject({waiting:3,joined_at:null});
    expect(await repo.paidUnits(substitute.id)).toHaveLength(0);
    await repo.markInitialPaid(app.applicationId,3);
    expect(await repo.row(app.id)).toMatchObject({waiting:3,paid:0});
    expect(await repo.row(substitute.id)).toMatchObject({waiting:0,paid:3,ready:3,assigned:0});
    expect(await repo.paidUnits(substitute.id)).toHaveLength(0);
    await service.sweep.assignPending();
    expect(await repo.row(app.id)).toMatchObject({waiting:3,paid:0,assigned:0});
    expect(await repo.row(substitute.id)).toMatchObject({waiting:0,paid:3,ready:0,assigned:3,fallback_ready:0});
  });

  it('rolls back a stale mixed hold and releases an abandoned reviewed checkout',async()=>{
    const original=await models(), replacement=await models();
    await run("update system_device_models set supported_features='[\"sos\"]' where id in (?,?)",[original.id,replacement.id]);
    const app=await onboardingRequest(original.id,3);
    await stock(original.model,1);
    const ids=await stock(replacement.model,2);
    const selection=[{requestId:app.id,modelId:replacement.id,quantity:2}];
    const review=await repo.reviewInitial(app.applicationId,selection);
    expect(review?.deviceCount).toBe(3);
    await run("update fleet_devices set hold_cause='manual' where id=?",[ids[0]]);
    await expect(repo.atomic(tx=>repo.reserveReviewed(app.applicationId,review!,randomUUID(),tx))).rejects.toThrow(/Stock|stock/);
    expect(await repo.initialCount(app.applicationId)).toBe(0);
    expect((await repo.forApplication(app.applicationId)).length).toBe(1);
    await run("update fleet_devices set hold_cause=null where id=?",[ids[0]]);
    const reference=randomUUID();
    await repo.atomic(tx=>repo.reserveReviewed(app.applicationId,review!,reference,tx));
    await repo.releaseReviewedPayment(reference);
    expect(await repo.validateReviewedPayment(reference,3)).toBe(false);
    expect(await repo.initialCount(app.applicationId)).toBe(0);
    expect(await repo.row(app.id)).toMatchObject({waiting:3,joined_at:null});
    expect((await repo.reviewInitial(app.applicationId,selection))?.deviceCount).toBe(3);
  });

  it('does not mark an underpayment paid and raises a billing alert',async()=>{
    const a=await models();
    const id=await request(a.id,1,4);
    await stock(a.model,1);
    await repo.atomic(tx=>repo.allocate(tx));
    const [offer]=(await service.offers.customer(id,token(id))).offers;
    await service.offers.checkout(id,offer!.id,token(id),8700000);
    const payment=initiateCharge.mock.lastCall![0].reference;
    await service.offers.settle(payment,'test-payments',true,{amountKobo:1,currency:'NGN'});
    expect(await repo.row(id)).toMatchObject({ready:0,paid:0,offered:1});
    expect(alert).toHaveBeenCalledWith(expect.objectContaining({alertType:'billing_alerts'}));
  });
});
