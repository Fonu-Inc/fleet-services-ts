import { createHmac, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { MikroORM } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { DEVICE_REQUEST_STOCK_LINE, buildSetupRequestCharges } from '@shared/devices';
import { getAuthOrm } from '../../apps/auth/src/contexts/auth/session/infrastructure/persistence/auth-orm';
import { DeviceSetupRequestPricingService, FIRST_M2M_PLAN_REQUIRED } from '@auth/device-stock/application/services/device-setup-request-pricing.service';
import { MikroLicencePeriodRepository } from '@auth/onboarding/infrastructure/persistence/mikro-licence-period.repository';
import { MikroRenewalFactsReader } from '@auth/onboarding/infrastructure/persistence/mikro-renewal-facts.reader';
import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { MikroDeviceSetupRequestRepository as AdminRequests } from '../../apps/auth/src/mikro-device-setup-request.repository';
import { CreateDeviceSetupRequestUseCase } from '../../apps/fleet/src/contexts/fleet/device-setup-requests/application/use-cases/create-device-setup-request.use-case';
import { MikroDeviceSetupRequestRepository as FleetRequests } from '../../apps/fleet/src/contexts/fleet/device-setup-requests/infrastructure/repositories/mikro-device-setup-request.repository';
import { DeviceRecordSchema, DeviceSetupRequestRecordSchema, getFleetOrm } from '../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm';
import { dbEnabled, getConfig } from './helper';
import { fleetSync, sqlAuthDeviceStock, sqlFleetSetupRequests, sqlFleetStock } from './fleet-stock.fake';
import { DeviceSetupPricingRepository } from '@auth/device-stock/infrastructure/persistence/device-setup-pricing.repository';
import { deviceStockServices } from './device-stock-services.fake';
import { BILLING_SETTING_KEYS } from '@auth/onboarding/domain/billing-settings.repository';
import { addDaysToDate, lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { MikroPaymentHistoryRepository } from '@auth/onboarding/infrastructure/persistence/mikro-payment-history.repository';
import { FirstPaymentReader } from '../../apps/auth/src/first-payment.reader';
import { IngestLicenceReader } from '../../apps/auth/src/ingest-licence.reader';
import { LicencePurchaseService } from '@auth/device-stock/application/services/licence-purchase.service';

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
  let service: ReturnType<typeof deviceStockServices>;
  let demoService: ReturnType<typeof deviceStockServices>;
  let invoiceSequence = 0;
  let legacyService: ReturnType<typeof deviceStockServices>;
  let facts: MikroRenewalFactsReader;
  let legacyPricing: DeviceSetupRequestPricingService;
  let licences: (demo: boolean) => LicencePurchaseService;
  const licenceActivated = vi.fn(async () => undefined);
  let settingsRef: unknown;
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
    settingsRef = settings;
    const authRun = (sql: string, params?: unknown[]) => auth.em.getConnection().execute(sql, params ?? []);
    repo = new DeviceStockWaitlistRepository(settings as never, sqlFleetStock(authRun), sqlFleetSetupRequests(authRun),
      fleetSync(settings, sqlFleetStock(authRun), sqlFleetSetupRequests(authRun)));
    requests = new AdminRequests(settings as never, sqlFleetSetupRequests(authRun));
    fleetRequests = new FleetRequests(settings as never, sqlAuthDeviceStock(authRun));
    submit = new CreateDeviceSetupRequestUseCase(fleetRequests,{ generateId: randomUUID } as never,{} as never);
    const mockPricing = { chargesFor:async (_tenant:string, quantity:number)=>buildSetupRequestCharges({
      quantity,planCode:'TEST',planName:'Test',licenceKobo:30000,devicePerDeviceKobo:0,installationPerDeviceKobo:20000,
    }), activateFirstStockPurchase:vi.fn(), recordStockPurchase:vi.fn() };
    const createService = (gateway: unknown, pricing: unknown = mockPricing) => deviceStockServices(repo, {
      fleet: sqlFleetStock(authRun), config: settings, gateway, pricing,
      alerts: { raise:vi.fn() }, installations: { autoBindUnits:async()=>[] },
    });
    service = createService({ name:'test-payments', isConfigured:()=>true,initiateCharge,verifyCharge });
    const demoGateway = { name:'paystack', demo:true, isConfigured:()=>false,
      initiateCharge:disabledGatewayCall, verifyCharge:disabledGatewayCall };
    demoService = createService(demoGateway);
    facts = new MikroRenewalFactsReader(settings as never);
    legacyPricing = new DeviceSetupRequestPricingService(
      new MikroLicencePeriodRepository(settings as never), facts,
      {findByCode:async (code:string)=>code==='m2m_standard'
        ? {code,name:'M2M Standard',validityDays:365,perDeviceYear1Ngn:77000,isActive:true} : null} as never,
      {getAll:async()=>({
        [BILLING_SETTING_KEYS.installationFeeEnterprise]:{value:5000},
        [BILLING_SETTING_KEYS.installationFeeOwnerOperator]:{value:3000},
      })} as never,
      {next:async()=>{const sequence=++invoiceSequence;return {number:`TEST-${sequence}`,prefix:'TEST',year:2026,sequence};}} as never,
      new DeviceSetupPricingRepository(),
    );
    legacyService = createService(demoGateway, legacyPricing);
    licences = (demo) => new LicencePurchaseService(settings as never, legacyPricing, new DeviceSetupPricingRepository(),
      {findByCode:async (code:string)=>code==='m2m_standard'
        ? {code,name:'M2M Standard',validityDays:365,perDeviceYear1Ngn:77000,isActive:true} : null} as never,
      {next:async()=>{const sequence=++invoiceSequence;return {number:`TEST-${sequence}`,prefix:'TEST',year:2026,sequence};}} as never,
      {name:'paystack',demo} as never, {licenceActivated} as never);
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
    await service.approvals.approveSetupStock(request,'staff',null);
    expect(await requests.findById(item.id)).toMatchObject({status:'awaiting_payment',charges:{totalKobo:70000}});
    expect(await repo.setupPaidUnitsReady(item.id)).toBe(false);
    expect(await repo.row(item.id)).toMatchObject({requested:3,offered:1,waiting:1,replaced:1});
    const substituteRows = (await repo.list()).filter(row => row.replaces_request_id===item.id);
    expect(substituteRows).toHaveLength(1);

    for(const id of [item.id,substituteRows[0]!.id]){
      const [offer] = (await service.offers.customer(id,token(id))).offers;
      expect(offer).toMatchObject({quantity:1,amountKobo:50000,state:'held'});
      await service.offers.checkout(id,offer!.id,token(id),50000);
    }
    expect(await service.offers.verifySetupPayment(item.id)).toEqual({verified:false});
    expect(await requests.findById(item.id)).toMatchObject({status:'awaiting_payment'});
    const [first,last] = initiateCharge.mock.calls.slice(-2).map(args=>args[0].reference);
    await service.offers.settle(first!,'test-payments',true,{amountKobo:50000,currency:'NGN'});
    expect(await requests.findById(item.id)).toMatchObject({status:'awaiting_payment'});
    verifyCharge.mockResolvedValueOnce({paid:true,amountKobo:50000,currency:'NGN'});
    expect(await service.offers.verifySetupPayment(item.id)).toEqual({verified:true});
    expect(verifyCharge).toHaveBeenLastCalledWith(last);
    expect(await requests.findById(item.id)).toMatchObject({status:'ready_for_installation'});
    expect(await repo.setupPaidUnitsReady(item.id)).toBe(false);
    await service.sweep.assignPending();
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
    await expect(service.approvals.approveSetupStock((await requests.findById(item.id))!,'staff',null)).rejects.toThrow(/stock changed/i);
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
    await service.approvals.approveSetupStock((await requests.findById(submitted.id))!,'staff',null);
    expect(await requests.findById(submitted.id)).toMatchObject({status:'awaiting_payment',charges:null});
    expect((await service.offers.customer(submitted.id,token(submitted.id))).offers).toEqual([]);
    const restocked = await unit(device);
    await repo.atomic(tx=>repo.allocate(tx));
    const [offer] = (await service.offers.customer(submitted.id,token(submitted.id))).offers;
    expect(offer).toMatchObject({quantity:1,state:'held',amountKobo:50000});
    await run("update fleet_devices set lifecycle_status='faulty' where id=?",[restocked]);
    const before=initiateCharge.mock.calls.length;
    await expect(service.offers.checkout(submitted.id,offer!.id,token(submitted.id),50000)).rejects.toThrow(/no longer available/i);
    expect(initiateCharge).toHaveBeenCalledTimes(before);
  });


  it('records a confirmed legacy plan without changing the subscription and activates only paid stock', async () => {
    const device = await model('Legacy-'+randomUUID().slice(0,8),'device',[],'asset');
    await unit(device);
    const cmd = command(device.id,2);
    const sourceId = randomUUID();
    await run(`insert into system_tenant_onboardings
      (id,tenant_id,invited_email,organization_type,bootstrap_role,status,company,subscription,device_provisioning,sim_assignment,features,created_by_user_id)
      values(?,?,?,'enterprise','ENTERPRISE_ADMIN','managed','{"companyName":"Legacy Transport"}',
      '{"planCode":"professional","billingCycle":"monthly"}','{}','{}','{}','staff')`,[sourceId,cmd.tenantId,cmd.requestingEmail]);
    const reviewed = await submit.review(device.id,cmd.quantity,cmd.useCase,[]);
    const { id } = await submit.execute({...cmd,stockFingerprint:reviewed.fingerprint,waitForRemainder:true});
    const request = (await requests.findById(id))!;
    await expect(legacyService.approvals.approveSetupStock(request,'staff',null)).rejects.toMatchObject({ code:FIRST_M2M_PLAN_REQUIRED });
    await expect(legacyService.approvals.approveSetupStock(request,'staff',null,'invalid')).rejects.toThrow(/available M2M licence plan/);
    expect(await repo.managed(id)).toBe(false);
    expect(await run('select m2m_plan_code from system_tenant_onboardings where id=?',[sourceId])).toEqual([{m2m_plan_code:null}]);

    await legacyService.approvals.approveSetupStock(request,'staff',null,'m2m_standard');
    expect(await run('select m2m_plan_code,subscription from system_tenant_onboardings where id=?',[sourceId])).toEqual([
      {m2m_plan_code:'m2m_standard',subscription:{planCode:'professional',billingCycle:'monthly'}},
    ]);
    expect(await run('select id from tenant_licence_periods where tenant_id=?',[cmd.tenantId])).toEqual([]);
    expect(await repo.atomic(tx=>legacyPricing.chargesFor(cmd.tenantId,1,tx))).toMatchObject({planCode:'m2m_standard'});
    const [offer] = (await legacyService.offers.customer(id,token(id))).offers;
    expect(offer).toMatchObject({quantity:1,state:'held'});
    expect(offer!.amountKobo).toBeGreaterThanOrEqual(7700000);
    await Promise.all([
      legacyService.offers.checkout(id,offer!.id,token(id),offer!.amountKobo),
      legacyService.offers.checkout(id,offer!.id,token(id),offer!.amountKobo),
    ]);
    const period = () => run('select plan_code,device_count,status,application_id from tenant_licence_periods where tenant_id=?',[cmd.tenantId]);
    expect(await period()).toEqual([{plan_code:'m2m_standard',device_count:1,status:'active',application_id:sourceId}]);
    expect(await repo.row(id)).toMatchObject({paid:1,waiting:1});
    expect(await facts.facts(cmd.tenantId,sourceId)).toMatchObject({
      applicationPlanCode:'m2m_standard',customerName:'Legacy Transport',customerType:'enterprise',
    });

    await unit(device);
    await repo.atomic(tx=>repo.allocate(tx));
    const newOffer=(await legacyService.offers.customer(id,token(id))).offers.find(row=>row.state==='held')!;
    await legacyService.offers.checkout(id,newOffer.id,token(id),newOffer.amountKobo);
    expect(await period()).toEqual([{plan_code:'m2m_standard',device_count:2,status:'active',application_id:sourceId}]);
    expect(await repo.row(id)).toMatchObject({paid:2,waiting:0});

    await run("update tenant_licence_periods set status='ended' where tenant_id=?",[cmd.tenantId]);
    await unit(device);
    const nextReview = await submit.review(device.id,1,cmd.useCase,[]);
    const next = await submit.execute({...cmd,quantity:1,stockFingerprint:nextReview.fingerprint});
    await expect(legacyService.approvals.approveSetupStock((await requests.findById(next.id))!,'staff',null,'m2m_standard'))
      .rejects.toThrow(/no active licence plan/);
    expect(await repo.managed(next.id)).toBe(false);
  });

  it('ignores an unpaid licence period and activates an admin-onboarded owner operator on its first paid request', async () => {
    const device = await model('Unpaid-'+randomUUID().slice(0,8),'device',[],'asset');
    await unit(device);
    const cmd = command(device.id,1);
    const sourceId = randomUUID();
    await run(`insert into system_tenant_onboardings
      (id,tenant_id,invited_email,organization_type,bootstrap_role,status,company,subscription,device_provisioning,sim_assignment,features,created_by_user_id,m2m_plan_code)
      values(?,?,?,'owner_operator','OWNER_OPERATOR','pending_activation','{"companyName":"Solo Haulage"}',
      '{"planCode":"professional","billingCycle":"monthly"}','{}','{}','{}','staff','m2m_standard')`,[sourceId,cmd.tenantId,cmd.requestingEmail]);
    const today = lagosDate(new Date());
    await run(`insert into tenant_licence_periods (tenant_id,application_id,plan_code,device_count,period_start,period_end,origin)
      values(?,?,'m2m_standard',1,?::date,?::date,'backfill')`,[cmd.tenantId,sourceId,today,addDaysToDate(today,365)]);
    const periods = new MikroLicencePeriodRepository(settingsRef as never);
    const reader = new FirstPaymentReader(settingsRef as never);
    expect(await periods.findActiveByTenant(cmd.tenantId,today)).toBeNull();
    expect(await reader.awaitingFirstPayment(cmd.tenantId)).toBe(true);

    const reviewed = await submit.review(device.id,cmd.quantity,cmd.useCase,[]);
    const { id } = await submit.execute({...cmd,stockFingerprint:reviewed.fingerprint});
    await legacyService.approvals.approveSetupStock((await requests.findById(id))!,'staff',null);
    const [offer] = (await legacyService.offers.customer(id,token(id))).offers;
    expect(offer!.amountKobo).toBe(7700000+300000);
    await legacyService.offers.checkout(id,offer!.id,token(id),offer!.amountKobo);

    expect(await run(`select status,origin,paid_at is not null as paid from tenant_licence_periods where tenant_id=? order by paid_at nulls first`,
      [cmd.tenantId])).toEqual([{status:'active',origin:'purchase',paid:true}]);
    expect(await periods.findActiveByTenant(cmd.tenantId,today)).toMatchObject({applicationId:sourceId,paidAt:expect.any(Date)});
    expect(await reader.awaitingFirstPayment(cmd.tenantId)).toBe(false);
    const payments = await new MikroPaymentHistoryRepository(settingsRef as never).listForTenant({tenantId:cmd.tenantId,page:1,limit:10});
    expect(payments.total).toBe(1);
    expect(payments.items[0]!.payment).toMatchObject({amountKobo:offer!.amountKobo,status:'paid'});
    expect(await run(`select provider from onboarding_payments where application_id=?`,[sourceId])).toEqual([{provider:'demo'}]);
  });

  it('lets an unlicensed owner operator with a fitted device pay the licence on its own through the stub', async () => {
    const tenantId = 'test-' + randomUUID();
    const sourceId = randomUUID();
    await run(`insert into system_tenant_onboardings
      (id,tenant_id,invited_email,organization_type,bootstrap_role,status,company,subscription,device_provisioning,sim_assignment,features,created_by_user_id,m2m_plan_code)
      values(?,?,'solo@example.test','owner_operator','OWNER_OPERATOR','pending_activation','{}','{}','{}','{}','{}','staff','m2m_standard')`,[sourceId,tenantId]);
    const today = lagosDate(new Date());
    await run(`insert into tenant_licence_periods (tenant_id,application_id,plan_code,device_count,period_start,period_end,origin)
      values(?,?,'m2m_standard',1,?::date,?::date,'backfill')`,[tenantId,sourceId,today,addDaysToDate(today,365)]);
    const fitted = await unit(await model('Fitted-'+randomUUID().slice(0,8),'device'));
    await run(`update fleet_devices set tenant_id=? where id=?`,[tenantId,fitted]);
    const actor = { userId:'u', name:'Solo', email:'solo@example.test', role:'OWNER_OPERATOR', tenantId };
    const ingest = new IngestLicenceReader(settingsRef as never);
    expect((await ingest.read(today)).unlicensedTenants).toContain(tenantId);

    await expect(licences(false).pay(actor as never, 7700000)).rejects.toThrow(/not available yet/);
    const quote = await licences(true).quote(tenantId);
    expect(quote).toEqual({planCode:'m2m_standard',planName:'M2M Standard',amountKobo:7700000,amountNgn:77000,deviceCount:1,validityDays:365,payable:true});
    await expect(licences(true).pay(actor as never, 7600000)).rejects.toThrow(/price changed/);

    const paid = await licences(true).pay(actor as never, 7700000);
    expect(paid).toMatchObject({paid:true,periodStart:today,periodEnd:addDaysToDate(today,365)});
    expect(licenceActivated).toHaveBeenCalledWith(expect.objectContaining({tenantId,planCode:'m2m_standard',periodStart:today,periodEnd:addDaysToDate(today,365)}));
    expect(await run(`select status,origin,paid_at is not null as paid from tenant_licence_periods where tenant_id=? order by status`,[tenantId]))
      .toEqual([{status:'active',origin:'purchase',paid:true}]);
    expect(await new FirstPaymentReader(settingsRef as never).awaitingFirstPayment(tenantId)).toBe(false);
    expect((await ingest.read(today)).unlicensedTenants).not.toContain(tenantId);
    const history = await new MikroPaymentHistoryRepository(settingsRef as never).listForTenant({tenantId,page:1,limit:10});
    expect(history.total).toBe(1);
    expect(history.items[0]!.payment).toMatchObject({amountKobo:7700000,status:'paid'});
    expect(await run(`select provider from onboarding_payments where tenant_id=?`,[tenantId])).toEqual([{provider:'demo'}]);
    expect(await licences(true).quote(tenantId)).toBeNull();
    await expect(licences(true).pay(actor as never, 7700000)).rejects.toThrow(/already has a licence/);
  });

  it('auto-pays just the held offer once in demo mode without a gateway', async () => {
    const device = await model('Demo-'+randomUUID().slice(0,8),'device',['fuel','sos'],'asset');
    const physical = await unit(device);
    const cmd = command(device.id,2);
    const checked = await submit.review(cmd.stockModelId,cmd.quantity,cmd.useCase,[]);
    const {id} = await submit.execute({...cmd,stockFingerprint:checked.fingerprint,waitForRemainder:true});
    await demoService.approvals.approveSetupStock((await requests.findById(id))!,'staff',null);
    const [offer] = (await demoService.offers.customer(id,token(id))).offers;
    expect(offer).toMatchObject({quantity:1,state:'held',amountKobo:50000});
    await expect(demoService.offers.checkout(id,offer!.id,token(id),49999)).rejects.toThrow(/review the current offer amount/i);
    expect(await demoService.offers.verifySetupPayment(id)).toEqual({verified:false});
    expect(await Promise.all([
      demoService.offers.checkout(id,offer!.id,token(id),50000),
      demoService.offers.checkout(id,offer!.id,token(id),50000),
    ])).toEqual([{autoPaid:true,authorizationUrl:null},{autoPaid:true,authorizationUrl:null}]);
    expect(await run("select provider,state,amount_kobo::int from device_stock_offer_payments where offer_id=?",[offer!.id]))
      .toEqual([{provider:'demo',state:'paid',amount_kobo:50000}]);
    expect(await demoService.offers.verifySetupPayment(id)).toEqual({verified:true});
    expect(await demoService.offers.verify(id,token(id))).toMatchObject({paid:1,waiting:1,offers:[{state:'paid'}]});
    expect(disabledGatewayCall).not.toHaveBeenCalled();
    expect(await requests.findById(id)).toMatchObject({status:'ready_for_installation',
      timeline:expect.arrayContaining([expect.objectContaining({note:'Dev test payment auto-confirmed'})])});
    await demoService.sweep.assignPending();
    expect(await repo.row(id)).toMatchObject({paid:1,assigned:1,waiting:1});
    expect(await run("select tenant_id from fleet_devices where id=?",[physical])).toEqual([{tenant_id:cmd.tenantId}]);
  });

  describe('a device partner approving with the system filling the rest', () => {
    const minute = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
    const stocked = async (m: Awaited<ReturnType<typeof model>>, count: number, from: number, owner?: string) => {
      const imeis: string[] = [];
      for (let i = 0; i < count; i++) {
        const id = await unit(m);
        const [row] = await run('update fleet_devices set created_at=? where id=? returning imei', [minute(from + i), id]) as { imei: string }[];
        if (owner) {
          const [own] = await run('select id from device_partner_models where partner_id=?', [owner]) as { id: string }[];
          await run(`insert into device_partner_restocks (id,partner_id,partner_model_id,imei,sim_number,status)
            values (?,?,?,?,'2348000000000','approved')`, [randomUUID(), owner, own!.id, row!.imei]);
        }
        imeis.push(row!.imei);
      }
      return imeis;
    };
    const partner = async (m: Awaited<ReturnType<typeof model>>) => {
      const id = randomUUID();
      await run(`insert into device_partners (id,company_name,contact_name,email,phone_number,status)
        values (?,'Test partner','Test contact',?,'+2348000000000','active')`, [id, `partner-${id}@example.test`]);
      await run(`insert into device_partner_models (id,partner_id,catalog_id,brand,manufacturer,model,device_type,status)
        values (?,?,?,?,?,?,'Tracker','approved')`, [randomUUID(), id, m.id, m.manufacturer, m.manufacturer, m.name]);
      return id;
    };
    const submitted = async (m: Awaited<ReturnType<typeof model>>, quantity: number, waitForRemainder = false) => {
      const cmd = command(m.id, quantity);
      const checked = await submit.review(cmd.stockModelId, cmd.quantity, cmd.useCase, []);
      return (await requests.findById((await submit.execute({ ...cmd, stockFingerprint: checked.fingerprint, waitForRemainder })).id))!;
    };
    const heldFor = async (requestId: string) => (await run(`select d.imei from device_stock_offers o
      join device_stock_offer_units u on u.offer_id=o.id join fleet_devices d on d.id=u.device_id
      where o.request_id=? and u.state='held' and d.hold_cause='stock_offer' order by d.imei`, [requestId]) as { imei: string }[]).map(r => r.imei);
    const approve = (request: Awaited<ReturnType<typeof submitted>>, partnerId: string, imeis: string[], fillRest = true) =>
      service.approvals.approvePartnerUnits(request, 'partner-user', null, { partnerId, imeis, fillRest });
    const sorted = (imeis: string[]) => [...imeis].sort();

    it('fills 0, 10 or 50 picks of a 50-unit request with only its own oldest units', async () => {
      const m = await model('Fill-' + randomUUID().slice(0, 8), 'fifty');
      const owner = await partner(m);
      const rival = await partner(m);
      await stocked(m, 20, 0);
      await stocked(m, 20, 1, rival);
      const own = await stocked(m, 150, 100, owner);

      const none = await submitted(m, 50);
      expect(await approve(none, owner, [])).toBe(50);
      expect(await heldFor(none.id)).toEqual(sorted(own.slice(0, 50)));

      const picks = own.slice(140, 150);
      const some = await submitted(m, 50);
      expect(await approve(some, owner, picks)).toBe(50);
      expect(await heldFor(some.id)).toEqual(sorted([...picks, ...own.slice(50, 90)]));

      const all = await submitted(m, 50);
      expect(await approve(all, owner, own.slice(90, 140))).toBe(50);
      expect(await heldFor(all.id)).toEqual(sorted(own.slice(90, 140)));
      expect(await requests.findById(all.id)).toMatchObject({ status: 'awaiting_payment' });
    });

    it('approves nothing when a picked unit is gone, and holds exactly the picks without fillRest', async () => {
      const m = await model('Fill-' + randomUUID().slice(0, 8), 'gone');
      const owner = await partner(m);
      const own = await stocked(m, 4, 0, owner);
      const request = await submitted(m, 2);
      await run("update fleet_devices set lifecycle_status='faulty' where imei=?", [own[3]]);
      await expect(approve(request, owner, [own[3]!])).rejects.toThrow(/no longer in stock/i);
      expect(await heldFor(request.id)).toEqual([]);
      expect(await requests.findById(request.id)).toMatchObject({ status: 'under_review' });

      expect(await approve(request, owner, [own[2]!, own[1]!], false)).toBe(2);
      expect(await heldFor(request.id)).toEqual(sorted([own[1]!, own[2]!]));
    });

    it('holds what there is when the customer waits, and says how many are missing when not', async () => {
      const m = await model('Fill-' + randomUUID().slice(0, 8), 'short');
      const owner = await partner(m);
      const own = await stocked(m, 5, 0, owner);
      const waits = await submitted(m, 5, true);
      const strict = await submitted(m, 5);
      await run("update fleet_devices set lifecycle_status='faulty' where imei in (?,?)", [own[3], own[4]]);

      await expect(approve(strict, owner, [])).rejects.toThrow(/2 more needed/);
      expect(await requests.findById(strict.id)).toMatchObject({ status: 'under_review' });
      expect(await heldFor(strict.id)).toEqual([]);

      expect(await approve(waits, owner, [own[0]!])).toBe(3);
      expect(await heldFor(waits.id)).toEqual(sorted(own.slice(0, 3)));
      expect(await repo.row(waits.id)).toMatchObject({ requested: 5, offered: 3, waiting: 2 });

      const empty = await submitted(m, 1, true);
      await expect(approve(empty, owner, [])).rejects.toThrow(/none of your units/i);
    });

    it('never gives one unit to two approvals running at once', async () => {
      const m = await model('Fill-' + randomUUID().slice(0, 8), 'race');
      const owner = await partner(m);
      const [rival, third] = [await partner(m), await partner(m)];
      await stocked(m, 4, 0, owner);
      await stocked(m, 2, 10, rival);
      await stocked(m, 2, 20, third);
      const [first, second, contested] = [await submitted(m, 3, true), await submitted(m, 3, true), await submitted(m, 1)];
      const results = await Promise.allSettled([
        approve(first, owner, []), approve(second, owner, []), approve(contested, rival, []), approve(contested, third, []),
      ]);
      const [a, b] = [await heldFor(first.id), await heldFor(second.id)];
      expect(a.length + b.length).toBe(4);
      expect(new Set([...a, ...b]).size).toBe(4);
      expect(results.slice(2).filter(r => r.status === 'rejected')).toHaveLength(1);
      expect(await heldFor(contested.id)).toHaveLength(1);
    });
  });
});
