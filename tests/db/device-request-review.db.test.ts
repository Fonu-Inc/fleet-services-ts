import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { MikroORM } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { DEVICE_REQUEST_STOCK_LINE, buildSetupRequestCharges } from '@shared/devices';
import { getAuthOrm } from '../../apps/auth/src/contexts/auth/session/infrastructure/persistence/auth-orm';
import { DeviceSetupRequestPricingService } from '@auth/device-stock/application/services/device-setup-request-pricing.service';
import { MikroLicencePeriodRepository } from '@auth/onboarding/infrastructure/persistence/mikro-licence-period.repository';
import { MikroRenewalFactsReader } from '@auth/onboarding/infrastructure/persistence/mikro-renewal-facts.reader';
import { CreateDeviceSetupRequestUseCase } from '../../apps/fleet/src/contexts/fleet/device-setup-requests/application/use-cases/create-device-setup-request.use-case';
import { MikroDeviceSetupRequestRepository as FleetRequests } from '../../apps/fleet/src/contexts/fleet/device-setup-requests/infrastructure/repositories/mikro-device-setup-request.repository';
import { DeviceRecordSchema, DeviceSetupRequestRecordSchema, getFleetOrm } from '../../apps/fleet/src/contexts/fleet/shared/infrastructure/persistence/fleet-orm';
import { dbEnabled, getConfig } from './helper';
import { sqlAuthDeviceStock } from './fleet-stock.fake';
import { DeviceSetupPricingRepository } from '@auth/device-stock/infrastructure/persistence/device-setup-pricing.repository';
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
  let fleetRequests: FleetRequests;
  let submit: CreateDeviceSetupRequestUseCase;
  let invoiceSequence = 0;
  let facts: MikroRenewalFactsReader;
  let legacyPricing: DeviceSetupRequestPricingService;
  let licences: (demo: boolean) => LicencePurchaseService;
  const licenceActivated = vi.fn(async () => undefined);
  let settingsRef: unknown;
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
    fleetRequests = new FleetRequests(settings as never, sqlAuthDeviceStock(authRun));
    submit = new CreateDeviceSetupRequestUseCase(fleetRequests,{ generateId: randomUUID } as never,{} as never);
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

});
