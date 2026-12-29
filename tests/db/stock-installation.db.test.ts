import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lagosToday } from '@shared/devices';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { InstallerAssignmentService } from '@auth/installation/application/services/installer-assignment.service';
import { transitionOrder } from '@auth/installation/domain/installation-order';
import { MikroInstallationJobReader } from '@auth/installation/infrastructure/persistence/mikro-installation-job.reader';
import { MikroInstallationCompletion, MikroInstallationOrderRepository, MikroInstallerRepository } from '@auth/installation/infrastructure/persistence/mikro-installation.repositories';
import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { StockInstallationService } from '@auth/device-stock/application/services/stock-installation.service';
import { dbEnabled, getConfig, getOrm } from './helper';
import { fleetSync, sqlFleetSetupRequests, sqlFleetStock } from './fleet-stock.fake';
import { StockInstallationRepository } from '@auth/device-stock/infrastructure/persistence/stock-installation.repository';
import { deviceStockServices } from './device-stock-services.fake';
import { legacyHeldOffer } from './legacy-stock-offer.fake';

describe.skipIf(!dbEnabled)('paid device requests and installation (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const config = { db: getConfig(), persistence: { backend: 'mikro-orm' }, auth: { jwtSecret: 'isolated-test-key-stock-install' },
    app: { tenantAppUrl: 'https://customer.example.test' }, mail: { transport: 'null' }, fleet: { installerMaxScheduledJobs: 3 } };
  const tenant = randomUUID();
  const request = randomUUID();
  const model = randomUUID();
  const installerId = randomUUID();
  const plateIds = [randomUUID(), randomUUID()];
  const email = 'device-buyer@example.test';
  const installerEmail = `test-installer-${installerId}@example.test`;
  const pickup = `stock-install-${tenant}`;
  const maker = `Test Stock Installation ${model.slice(0, 8)}`;
  const state = `Test-${model.slice(0, 8)}`;
  const run = <T = unknown>(sql: string, params: unknown[] = []) => orm.em.getConnection().execute(sql, params) as Promise<T>;
  const setupRequests = sqlFleetSetupRequests(run);
  const sync = fleetSync(config, sqlFleetStock(run), setupRequests);
  const repo = new DeviceStockWaitlistRepository(config as never, setupRequests, sync);
  const orders = new MikroInstallationOrderRepository(config as never, sync);
  const installers = new MikroInstallerRepository(config as never);
  const ready = vi.fn();
  const publish = vi.fn(async (_msg: { recipient: string; channel: string; content: string }, _messageId?: string) => {});
  const send = vi.fn(async (_mail: { to: string; subject: string; template: string; kind?: string }) => {});
  const stock = deviceStockServices(repo, {
    fleet: sqlFleetStock(run), config, mailer: { send }, gateway: { name: 'demo', demo: true, isConfigured: () => false },
    pricing: { chargesFor: async (_id: string, qty: number) => ({totalKobo: 123_000 * qty}), activateFirstStockPurchase: ready, recordStockPurchase: vi.fn() },
    notifications: { publish },
  });
  const notify = vi.fn(async () => {});
  const installation = new StockInstallationService(repo, installers, orders,
    new InstallerAssignmentService(installers, orders, config as never), { notify } as never, config as never, new StockInstallationRepository());
  const day = (days: number) => new Date(lagosToday(new Date()).getTime() + days * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    orm = await getOrm();
    await run(`create table if not exists fleet_devices (
      id varchar(64) primary key, imei varchar(64) not null unique, manufacturer varchar(128), model varchar(128), firmware_version varchar(64),
      tenant_id varchar(64) not null, status varchar(32), lifecycle_status varchar(32), vehicle_id varchar(64),
      hold_cause varchar(16), held_at timestamptz, assigned_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now()
    )`);
    await run(`create table if not exists fleet_device_setup_requests (
      id varchar(64) primary key, tenant_id varchar(64), status varchar(32), preferred_date varchar(32), vehicle_id varchar(64),
      pickup_location_id varchar(64), updated_at timestamptz, timeline jsonb default '[]'
    )`);
    // Other DB suites may have created their own minimal Fleet fixture first.
    await run("alter table fleet_device_setup_requests add column if not exists preferred_date varchar(32), add column if not exists vehicle_id varchar(64), add column if not exists pickup_location_id varchar(64)");
    await run(`create table if not exists fleet_vehicles (
      id varchar(64) primary key, tenant_id varchar(64), plate_number varchar(64), make varchar(64), model varchar(128),
      year int, vin varchar(32), type varchar(32), status varchar(16)
    )`);
    await run("alter table fleet_vehicles add column if not exists papers_required boolean not null default false");
    await run("insert into pickup_locations (id,state,area,name,address,latitude,longitude) values (?,?,'Ikeja','Pickup test site','1 Test Road',6.6018,3.3515)", [pickup, state]);
    await run(`insert into fleet_device_setup_requests (id, tenant_id, status, pickup_location_id)
      values (?,?,'awaiting_payment',?)`, [request, tenant, pickup]);
    for (const [i,id] of plateIds.entries()) {
      await run("insert into fleet_vehicles (id,tenant_id,plate_number,make,model,status) values (?, ?, ?, 'Test', 'Vehicle', 'active')", [id,tenant,`TEST-00${i}`]);
    }
    await run(`insert into system_device_models(id,manufacturer,model,protocol_type,status,created_by_user_id)
      values(?,?,'Test Model','tcp','supported','test')`, [model, maker]);
    await repo.atomic(async tx => {
      await repo.insert({ id: request, tenant_id: tenant, application_id: null, catalog_id: model,
        reference: 'DVR-TEST', organisation: 'Test account', email, requested: 2 }, true, tx);
      await repo.join(await repo.row(request, tx), tx);
    });
    await installers.save({
      id: installerId, userId: randomUUID(), code: `INS-${installerId.slice(0, 8)}`, firstName:'Test', lastName:'Installer', fullName:'Test Installer',
      email:installerEmail, phoneNumber:'+2348000000000', team:'Test', state, city:'Ikeja', serviceAreas:[state],
      capabilities:['device_installation'], partnerId:null, photoKey:null, notificationPreferences:null, displayPreferences:null,
      status:'active', maxActiveJobs:3, lastActivityAt:null, createdAt:new Date(), updatedAt:new Date(),
    });
  });
  afterAll(async () => { await orm?.close(); });

  async function importOne() {
    const id = randomUUID();
    await run(`insert into fleet_devices(id,imei,manufacturer,model,tenant_id,status,lifecycle_status)
      values(?,?,?,'Test Model',?,'active','registered')`, [id,id.slice(-12),maker,SYSTEM_TENANT_ID]);
    return id;
  }
  async function pay(offerId: string) {
    const { token } = await stock.offers.tenantOfferAccess(tenant,request,request);
    const result = await stock.offers.checkout(request,offerId,token,123_000);
    expect(result).toEqual({autoPaid:true,authorizationUrl:null});
    await stock.sweep.assignPending();
  }
  const booking = (offerId: string, vehicleId: string, timeSlot: 'morning' | 'afternoon' = 'morning') => ({
    offerId,date:day(2),timeSlot,vehicleIds:[vehicleId],contactName:'Test buyer',contactPhone:'08000000000',
  });

  it('emails a held offer left from before pay first, takes dev payment and books each paid batch once', async () => {
    await stock.sweep.sweep();
    expect(await stock.offers.tenantPaymentOffers(tenant,request)).toEqual([]);
    expect(send.mock.calls.filter(([mail]) => mail.to === email && mail.template.includes('Review offer and pay'))).toHaveLength(0);
    const firstDevice = await importOne();
    await stock.sweep.sweep();
    expect(await repo.offers(request)).toEqual([]);
    await legacyHeldOffer(run, repo, request);
    send.mockImplementationOnce(async () => { throw new Error('test email broker unavailable'); });
    await stock.sweep.sendPending();
    expect((await repo.offers(request))[0].email_status).toBe('Failed');
    await run("update device_stock_email set updated_at=now() - interval '3 minutes' where request_id=? and offer_id is not null", [request]);
    await stock.sweep.sendPending();
    const [first] = await repo.offers(request);
    const link = `https://customer.example.test/stock-offer/${request}?request=${request}`;
    expect(first.state).toBe('held');
    expect(first.email_status).toBe('Sent');
    const emailOffers = send.mock.calls.filter(([mail]) => mail.to === email && mail.template.includes(link));
    expect(emailOffers).toHaveLength(2);
    expect(emailOffers.every(([mail]) => mail.kind === 'device_stock_offer')).toBe(true);
    expect(await stock.offers.tenantPaymentOffers(tenant,request)).toMatchObject([{ id: request, quantity: 1 }]);
    expect(await stock.offers.tenantPaymentOffers('different-tenant',request)).toEqual([]);
    await expect(stock.offers.tenantOfferAccess('different-tenant',request,request)).rejects.toThrow('Device offer not found');
    expect(await stock.waitlist.detail(request)).not.toHaveProperty('offerUrl');
    await expect(installation.book(tenant,request,booking(first.id,plateIds[0]))).rejects.toThrow('Paid device offer not found');
    await pay(first.id);
    await expect(installation.options('different-tenant',request)).rejects.toThrow('Device request not found');
    expect(await installation.slots(tenant,request,day(2))).toEqual(['morning','afternoon']);
    const options = await installation.options(tenant,request);
    expect(options.batches).toMatchObject([{offerId:first.id,quantity:1,canBook:true}]);
    const [one, replay] = await Promise.all([
      installation.book(tenant,request,booking(first.id,plateIds[0])),
      installation.book(tenant,request,booking(first.id,plateIds[0])),
    ]);
    expect(one.id).toBe(replay.id);
    const order = await orders.findById(one.id);
    expect(order).toMatchObject({applicationId:null,stockOfferId:first.id,installerId,status:'assigned',latitude:6.6018,longitude:3.3515});
    expect(await orders.saveDetails({...order!,lga:'Ikeja',latitude:6.61,longitude:3.36},'assigned')).toBe(true);
    expect(await orders.findById(one.id)).toMatchObject({lga:'Ikeja',latitude:6.61,longitude:3.36});
    expect(await orders.findByTenantId(tenant)).toBeNull();
    expect(await orders.findAssignments(one.id)).toMatchObject([{vehicleId:plateIds[0],fleetDeviceId:firstDevice}]);
    const jobs = await new MikroInstallationJobReader(config as never).list({installerId}, {page:1,limit:25});
    expect(jobs.items).toMatchObject([{ customerName:'Test account', firstVehicle:{registrationNumber:'TEST-000'}, order:{id:one.id} }]);
    expect(await installation.slots(tenant,request,day(2))).toEqual(['afternoon']);
    expect(notify).toHaveBeenCalledTimes(1);

    publish.mockImplementationOnce(async msg => { if(msg.recipient===installerEmail) throw new Error('test handoff unavailable'); });
    await stock.sweep.sendInstallerNotices();
    await stock.sweep.sendInstallerNotices();
    await stock.sweep.sendInstallerNotices();
    const notices=publish.mock.calls.filter(([msg])=>msg.content.includes(order!.orderNumber));
    expect(notices.filter(([msg])=>msg.channel==='sms')).toHaveLength(1);
    const emailNotices=notices.filter(([msg])=>msg.channel==='email');
    expect(emailNotices).toHaveLength(2);
    expect(emailNotices[0][1]).toBe(emailNotices[1][1]);

    const secondDevice = await importOne();
    await legacyHeldOffer(run, repo, request);
    const second = (await repo.offers(request)).find(offer => offer.id !== first.id)!;
    expect(second.state).toBe('held');
    await pay(second.id);
    await expect(installation.book(tenant,request,booking(second.id,plateIds[1]))).rejects.toThrow('slot is no longer available');
    const two = await installation.book(tenant,request,booking(second.id,plateIds[1],'afternoon'));
    expect(two.id).not.toBe(one.id);
    expect(await orders.findAssignments(two.id)).toMatchObject([{vehicleId:plateIds[1],fleetDeviceId:secondDevice}]);
    expect(await stock.offers.tenantPaymentOffers(tenant,request)).toEqual([]);

    const handOver = vi.fn(async () => {});
    const completion = new MikroInstallationCompletion(config as never, sync);
    for (const id of [one.id,two.id]) {
      const assigned = (await orders.findById(id))!;
      const now = new Date();
      const accepted = transitionOrder(assigned,'scheduled',now);
      await orders.transition(accepted,'assigned');
      const started = transitionOrder(accepted,'in_progress',now);
      await orders.transition(started,'scheduled');
      expect(await completion.complete(transitionOrder(started,'completed',now),'in_progress',handOver)).toBe(true);
      const [row] = await run<{status:string}[]>('select status from fleet_device_setup_requests where id=?',[request]);
      expect(row.status).toBe(id===one.id ? 'installation_in_progress' : 'completed');
    }
    expect(handOver).toHaveBeenCalledTimes(2);
    expect(ready).toHaveBeenCalledTimes(2);
  });
});
