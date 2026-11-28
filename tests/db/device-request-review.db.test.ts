import { createHmac, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { MikroORM } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { DEVICE_REQUEST_STOCK_LINE, buildSetupRequestCharges } from '@shared/devices';
import { getAuthOrm } from '../../apps/auth/src/contexts/auth/session/infrastructure/persistence/auth-orm';
import { DeviceStockWaitlistRepository } from '../../apps/auth/src/device-stock-waitlist.repository';
import { DeviceStockWaitlistService } from '../../apps/auth/src/device-stock-waitlist.service';
import { MikroDeviceSetupRequestRepository as AdminRequests } from '../../apps/auth/src/mikro-device-setup-request.repository';
import { CreateDeviceSetupRequestUseCase } from '../../apps/fleet/src/contexts/fleet/device-setup-requests/application/use-cases/create-device-setup-request.use-case';
import { MikroDeviceSetupRequestRepository as FleetRequests } from '../../apps/fleet/src/contexts/fleet/device-setup-requests/infrastructure/repositories/mikro-device-setup-request.repository';
import { DeviceRecordSchema, DeviceSetupRequestRecordSchema, getFleetOrm } from '../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm';
import { dbEnabled, getConfig } from './helper';

// Keep this test independent of unrelated fleet migrations that require PostGIS.
vi.mock('../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm')>(),
  getFleetOrm: vi.fn(),
}));

describe.skipIf(!dbEnabled)('tenant device request stock and payment review', () => {
  const dbName = 'tm_device_review_' + randomUUID().slice(0, 8);
  const key = 'isolated-device-request-test-key';
  let auth: Awaited<ReturnType<typeof getAuthOrm>>;
  let fleet: Awaited<ReturnType<typeof getFleetOrm>>;
  let bootstrap: MikroORM;
  let requests: AdminRequests;
  let fleetRequests: FleetRequests;
  let submit: CreateDeviceSetupRequestUseCase;
  let repo: DeviceStockWaitlistRepository;
  let service: DeviceStockWaitlistService;
  let demoService: DeviceStockWaitlistService;
  const disabledGatewayCall = vi.fn(async () => { throw new Error("No payment gateway is configured"); });
  const initiateCharge = vi.fn(async ({ reference }: { reference: string }) => ({ reference, authorizationUrl: 'https://payments.example.test/' + reference }));
  const verifyCharge = vi.fn(async (_reference: string): Promise<{ paid: boolean; amountKobo?: number; currency?: string }> => ({ paid: false }));
  const token = (id: string) => createHmac('sha256', key).update(`truckmoov/device-stock-offer/v1/${id}`).digest('hex');
  const run = (sql: string, params: unknown[] = []) => auth.em.getConnection().execute(sql, params);
  const model = async (manufacturer: string, name: string, features: string[] = [], deviceType = 'hardwired') => {
    const id = randomUUID();
    await run(`insert into system_device_models (id,manufacturer,model,protocol_type,status,created_by_user_id,supported_features,device_type)
      values (?,?,?,'TCP','supported','tester',?::jsonb,?)`,[id,manufacturer,name,JSON.stringify(features),deviceType]);
    return { id, manufacturer, name };
  };
  const unit = async (m: Awaited<ReturnType<typeof model>>) => {
    const id = randomUUID();
    const imei = (BigInt('0x' + id.replaceAll('-', '')) % (10n ** 15n)).toString().padStart(15,'0');
    await run(`insert into fleet_devices(id,imei,manufacturer,model,firmware_version,tenant_id,status,lifecycle_status)
      values(?,?,?,?,'1',?,'active','assignable')`,[id,imei,m.manufacturer,m.name,SYSTEM_TENANT_ID]);
    return id;
  };
  const command = (id: string, quantity: number) => ({
    tenantId: 'test-' + randomUUID(), requestingEmail: 'tenant@example.test', stockModelId: id, quantity,
    pickupLocationId: 'test-store', useCase: 'Fleet tracking',
  });

  beforeAll(async () => {
    bootstrap = await MikroORM.init({ ...getConfig(), entities: [DeviceSetupRequestRecordSchema] });
    await bootstrap.em.getConnection().execute(`create database ${dbName}`);
    const db = { ...getConfig(), dbName };
    auth = await getAuthOrm(db);
    fleet = await MikroORM.init({ ...db, entities: [DeviceRecordSchema, DeviceSetupRequestRecordSchema] });
    await fleet.schema.createSchema();
    vi.mocked(getFleetOrm).mockResolvedValue(fleet);
    const settings = { db, persistence: { backend:'mikro-orm' }, auth: { jwtSecret:key }, app: { tenantAppUrl:'https://example.test' } };
    repo = new DeviceStockWaitlistRepository(settings as never);
    requests = new AdminRequests(settings as never);
    fleetRequests = new FleetRequests(settings as never);
    submit = new CreateDeviceSetupRequestUseCase(fleetRequests,{ generateId: randomUUID } as never,{} as never);
    const createService = (gateway: unknown) => new DeviceStockWaitlistService(repo, settings as never, {} as never,
      gateway as never,
      {} as never, {} as never, {} as never,
      { chargesFor:async (_tenant:string, quantity:number)=>buildSetupRequestCharges({
        quantity,planCode:'TEST',planName:'Test',licencePerDeviceKobo:30000,installationPerDeviceKobo:20000,
      }) } as never,
      { raise:vi.fn() } as never,{ autoBindUnits:async()=>[] } as never,
      {} as never,{} as never,{} as never);
    service = createService({ name:'test-payments', isConfigured:()=>true,initiateCharge,verifyCharge });
    demoService = createService({ name:'paystack', demo:true, isConfigured:()=>false,
      initiateCharge:disabledGatewayCall, verifyCharge:disabledGatewayCall });
  });

  afterAll(async () => {
    await auth?.close();
    await fleet?.close();
    if (bootstrap) {
      await bootstrap.em.getConnection().execute(`drop database if exists ${dbName}`);
      await bootstrap.close();
    }
    await rm(`apps/auth/src/migrations/.snapshot-${dbName}.json`, { force: true });
  });

  it('offers compatible physical alternatives in order, and never saves an unreviewed or stale request', async () => {
    const brand = 'Test-' + randomUUID().slice(0, 8);
    const original = await model(brand,'original',['obd2']);
    const local = await model(brand,'alternate',['obd2']);
    const other = await model(brand+'-other','compatible',['obd2']);
    const incompatible = await model(brand,'incompatible',['obd2'],'asset');
    const [last] = await Promise.all([unit(local),unit(other),unit(incompatible)]);
    const cmd = command(original.id,1);
    await expect(submit.execute(cmd)).rejects.toThrow(/review device stock/i);
    const initial = await submit.review(cmd.stockModelId,cmd.quantity,cmd.useCase,[]);
    expect(initial.lines[0]).toMatchObject({ alternativeKind:'models', options:[{modelId:local.id,available:1}] });
    const selections = [{ requestId:DEVICE_REQUEST_STOCK_LINE,modelId:local.id,quantity:1 }];
    const chosen = await submit.review(cmd.stockModelId,cmd.quantity,cmd.useCase,selections);
    await run("update fleet_devices set lifecycle_status='faulty' where id=?",[last]);
    await expect(submit.execute({...cmd,stockFingerprint:chosen.fingerprint,stockSelections:selections})).rejects.toThrow(/stock changed/i);
    const updated = await submit.review(cmd.stockModelId,cmd.quantity,cmd.useCase,[]);
    expect(updated.lines[0]).toMatchObject({ alternativeKind:'manufacturers', options:[{modelId:other.id,available:1}] });
    await expect(submit.execute({...cmd,stockFingerprint:updated.fingerprint})).rejects.toThrow(/join the waitlist/i);
    expect(await fleetRequests.findAll({tenantId:cmd.tenantId})).toHaveLength(0);
    await run("update fleet_devices set lifecycle_status='faulty' where model=? and manufacturer=?",[other.name,other.manufacturer]);
  });

  it('holds only the authorised mix after approval, bills only the held units and advances on provider confirmation', async () => {
    const brand = 'Test-' + randomUUID().slice(0, 8);
    const original = await model(brand,'requested');
    const alternate = await model(brand,'alternate');
    const [main, substitute] = await Promise.all([unit(original),unit(alternate)]);
    const cmd = command(original.id,3);
    const selections = [{ requestId:DEVICE_REQUEST_STOCK_LINE,modelId:alternate.id,quantity:1 }];
    const reviewed = await submit.review(cmd.stockModelId,cmd.quantity,cmd.useCase,selections);
    const item = (await submit.execute({...cmd,stockFingerprint:reviewed.fingerprint,stockSelections:selections,waitForRemainder:true}));
    await repo.atomic(tx=>repo.allocate(tx));
    expect(await repo.managed(item.id)).toBe(false);
    expect(await run("select hold_cause from fleet_devices where id in (?,?)",[main,substitute])).toEqual([{hold_cause:null},{hold_cause:null}]);

    const request = (await requests.findById(item.id))!;
    expect(request.stockReview).toMatchObject({waitForRemainder:true,mix:[{model:original.name,quantity:1},{model:alternate.name,quantity:1}]});
    await service.approveSetupStock(request,'staff',null);
    expect(await requests.findById(item.id)).toMatchObject({status:'awaiting_payment',charges:{totalKobo:100000}});
    expect(await repo.setupPaidUnitsReady(item.id)).toBe(false);
    expect(await repo.row(item.id)).toMatchObject({requested:3,offered:1,waiting:1,replaced:1});
    const substituteRows = (await repo.list()).filter(row => row.replaces_request_id===item.id);
    expect(substituteRows).toHaveLength(1);

    for(const id of [item.id,substituteRows[0]!.id]){
      const [offer] = (await service.customer(id,token(id))).offers;
      expect(offer).toMatchObject({quantity:1,amountKobo:50000,state:'held'});
      await service.checkout(id,offer!.id,token(id),50000);
    }
    expect(await service.verifySetupPayment(item.id)).toEqual({verified:false});
    expect(await requests.findById(item.id)).toMatchObject({status:'awaiting_payment'});
    const [first,last] = initiateCharge.mock.calls.slice(-2).map(args=>args[0].reference);
    await service.settle(first!,'test-payments',true,{amountKobo:50000,currency:'NGN'});
    expect(await requests.findById(item.id)).toMatchObject({status:'awaiting_payment'});
    verifyCharge.mockResolvedValueOnce({paid:true,amountKobo:50000,currency:'NGN'});
    expect(await service.verifySetupPayment(item.id)).toEqual({verified:true});
    expect(verifyCharge).toHaveBeenLastCalledWith(last);
    expect(await requests.findById(item.id)).toMatchObject({status:'ready_for_installation'});
    expect(await repo.setupPaidUnitsReady(item.id)).toBe(false);
    await service.assignPending();
    expect(await repo.setupPaidUnitsReady(item.id)).toBe(true);
    expect(await run("select tenant_id from fleet_devices where id in (?,?)",[main,substitute])).toEqual([
      {tenant_id:cmd.tenantId},{tenant_id:cmd.tenantId},
    ]);
    expect(await repo.row(item.id)).toMatchObject({waiting:1});
  });

  it('rolls back a full-quantity approval if stock disappeared and the customer did not opt to wait', async () => {
    const device = await model('Test-'+randomUUID().slice(0,8),'only');
    const [first,second] = await Promise.all([unit(device),unit(device)]);
    const cmd = command(device.id,2);
    const checked = await submit.review(cmd.stockModelId,cmd.quantity,cmd.useCase,[]);
    const item = (await submit.execute({...cmd,stockFingerprint:checked.fingerprint}));
    await run("update fleet_devices set lifecycle_status='faulty' where id=?",[second]);
    await expect(service.approveSetupStock((await requests.findById(item.id))!,'staff',null)).rejects.toThrow(/stock changed/i);
    expect(await requests.findById(item.id)).toMatchObject({status:'under_review',charges:null});
    expect(await repo.managed(item.id)).toBe(false);
    expect(await run('select hold_cause from fleet_devices where id=?',[first])).toEqual([{hold_cause:null}]);
  });

  it('approves a zero-stock request without a charge and creates a payable offer only after a restock', async () => {
    const device = await model('Test-'+randomUUID().slice(0,8),'not-in-stock',['obd2','sos'],'asset');
    const cmd = command(device.id,1);
    const checked = await submit.review(cmd.stockModelId,cmd.quantity,cmd.useCase,[]);
    expect(checked.lines[0]).toMatchObject({ originalNow:0,options:[],waiting:1 });
    const submitted = await submit.execute({...cmd,stockFingerprint:checked.fingerprint,waitForRemainder:true});
    await service.approveSetupStock((await requests.findById(submitted.id))!,'staff',null);
    expect(await requests.findById(submitted.id)).toMatchObject({status:'awaiting_payment',charges:null});
    expect((await service.customer(submitted.id,token(submitted.id))).offers).toEqual([]);
    const restocked = await unit(device);
    await repo.atomic(tx=>repo.allocate(tx));
    const [offer] = (await service.customer(submitted.id,token(submitted.id))).offers;
    expect(offer).toMatchObject({quantity:1,state:'held',amountKobo:50000});
    await run("update fleet_devices set lifecycle_status='faulty' where id=?",[restocked]);
    const before=initiateCharge.mock.calls.length;
    await expect(service.checkout(submitted.id,offer!.id,token(submitted.id),50000)).rejects.toThrow(/no longer available/i);
    expect(initiateCharge).toHaveBeenCalledTimes(before);
  });


  it('auto-pays just the held offer once in demo mode without a gateway', async () => {
    const device = await model('Demo-'+randomUUID().slice(0,8),'device',['fuel','sos'],'asset');
    const physical = await unit(device);
    const cmd = command(device.id,2);
    const checked = await submit.review(cmd.stockModelId,cmd.quantity,cmd.useCase,[]);
    const {id} = await submit.execute({...cmd,stockFingerprint:checked.fingerprint,waitForRemainder:true});
    await demoService.approveSetupStock((await requests.findById(id))!,'staff',null);
    const [offer] = (await demoService.customer(id,token(id))).offers;
    expect(offer).toMatchObject({quantity:1,state:'held',amountKobo:50000});
    await expect(demoService.checkout(id,offer!.id,token(id),49999)).rejects.toThrow(/review the current offer amount/i);
    expect(await demoService.verifySetupPayment(id)).toEqual({verified:false});
    expect(await Promise.all([
      demoService.checkout(id,offer!.id,token(id),50000),
      demoService.checkout(id,offer!.id,token(id),50000),
    ])).toEqual([{autoPaid:true,authorizationUrl:null},{autoPaid:true,authorizationUrl:null}]);
    expect(await run("select provider,state,amount_kobo::int from device_stock_offer_payments where offer_id=?",[offer!.id]))
      .toEqual([{provider:'demo',state:'paid',amount_kobo:50000}]);
    expect(await demoService.verifySetupPayment(id)).toEqual({verified:true});
    expect(await demoService.verify(id,token(id))).toMatchObject({paid:1,waiting:1,offers:[{state:'paid'}]});
    expect(disabledGatewayCall).not.toHaveBeenCalled();
    expect(await requests.findById(id)).toMatchObject({status:'ready_for_installation',
      timeline:expect.arrayContaining([expect.objectContaining({note:'Dev test payment auto-confirmed'})])});
    await demoService.assignPending();
    expect(await repo.row(id)).toMatchObject({paid:1,assigned:1,waiting:1});
    expect(await run("select tenant_id from fleet_devices where id=?",[physical])).toEqual([{tenant_id:cmd.tenantId}]);
  });

});
