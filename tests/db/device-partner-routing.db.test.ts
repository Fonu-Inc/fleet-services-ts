import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { MikroInstallerRepository } from '@auth/installation/infrastructure/persistence/mikro-installation.repositories';
import { DevicePartnerRepository } from '@auth/device-partner/infrastructure/device-partner.repository';
import { SqlInstallerPool } from '@auth/device-partner/infrastructure/sql-installer-pool';
import type { StoredInstaller } from '@auth/installation/domain/installer.repository';
import { dbEnabled, getConfig, getOrm } from './helper';
import { fleetSync, sqlFleetSetupRequests, sqlFleetStock } from './fleet-stock.fake';

describe.skipIf(!dbEnabled)('device partner stock routing (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const config = { db: getConfig(), persistence: { backend: 'mikro-orm' }, auth: { jwtSecret: 'isolated-test-key-partner-routing' },
    app: { tenantAppUrl: 'https://customer.example.test' }, mail: { transport: 'null' } };
  const run = (sql: string, params: unknown[] = []) => orm.em.getConnection().execute(sql, params);
  const setupRequests = sqlFleetSetupRequests(run);
  const repo = new DeviceStockWaitlistRepository(config as never, sqlFleetStock(run), setupRequests,
    fleetSync(config, sqlFleetStock(run), setupRequests));
  const installers = new MikroInstallerRepository(config as never);
  const pool = new SqlInstallerPool(new DevicePartnerRepository(config as never));
  const model = 'PR-' + randomUUID().slice(0, 8);
  const catalogId = randomUUID();

  beforeAll(async () => {
    orm = await getOrm();
    await run(`create table if not exists fleet_devices (
      id varchar(64) primary key, imei varchar(64) not null unique, manufacturer varchar(128), model varchar(128), firmware_version varchar(64),
      tenant_id varchar(64) not null, status varchar(32), lifecycle_status varchar(32), vehicle_id varchar(64),
      hold_cause varchar(16), held_at timestamptz, assigned_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now()
    )`);
    await run(`insert into system_device_models(id,manufacturer,model,protocol_type,status,created_by_user_id)
      values(?,'RouteKing',?,'tcp','supported','test')`, [catalogId, model]);
  });
  afterAll(async () => { await orm?.close(); });

  async function partner(kycVerified: boolean) {
    const id = randomUUID();
    await run(`insert into device_partners (id,company_name,contact_name,email,phone_number,status)
      values (?,'Test partner','Test contact',?,'+2348000000000','active')`, [id, `partner-${id}@example.test`]);
    if (kycVerified) await run("insert into kyc_records (subject_type,subject_id,status) values ('partner',?,'verified')", [id]);
    const modelId = randomUUID();
    await run(`insert into device_partner_models (id,partner_id,catalog_id,brand,manufacturer,model,device_type,status)
      values (?,?,?,'RouteKing','RouteKing',?,'Tracker','approved')`, [modelId, id, catalogId, model]);
    const installer = await installerOf(id);
    return { id, modelId, installer };
  }

  async function installerOf(partnerId: string | null): Promise<StoredInstaller> {
    const id = randomUUID();
    const installer: StoredInstaller = {
      id, userId: randomUUID(), partnerId, code: 'INS-' + id.slice(0, 6), firstName: 'Test', lastName: 'Installer', fullName: 'Test Installer',
      email: `installer-${id}@example.test`, phoneNumber: '+2348000000000', team: 'Test', state: 'Lagos', city: 'Ikeja', serviceAreas: ['Lagos'],
      capabilities: ['device_installation'], photoKey: null, notificationPreferences: null, displayPreferences: null, availability: "available", availabilityChangedAt: null,
      status: 'active', maxActiveJobs: 3, lastActivityAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    await installers.save(installer);
    await run("insert into kyc_records (subject_type,subject_id,status) values ('installer',?,'verified')", [id]);
    return installer;
  }

  async function units(count: number, owner?: { id: string; modelId: string }) {
    const imeis: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      const imei = (BigInt('0x' + id.replaceAll('-', '')) % 10n ** 15n).toString().padStart(15, '0');
      await run(`insert into fleet_devices(id,imei,manufacturer,model,tenant_id,status,lifecycle_status)
        values(?,?,'RouteKing',?,?,'active','registered')`, [id, imei, model, SYSTEM_TENANT_ID]);
      if (owner) {
        await run(`insert into device_partner_restocks (id,partner_id,partner_model_id,imei,sim_number,status)
          values (?,?,?,?,'2348000000000','approved')`, [randomUUID(), owner.id, owner.modelId, imei]);
      }
      imeis.push(imei);
    }
    return imeis;
  }

  const held = async (imeis: string[]) => ((await run(
    `select count(*)::int n from fleet_devices where hold_cause = 'stock_offer' and imei in (select jsonb_array_elements_text(?::jsonb))`,
    [JSON.stringify(imeis)])) as { n: number }[])[0]!.n;

  it('holds the biggest ready partner first, then other ready partners, then unpartnered stock, never an unverified partner', async () => {
    const small = await partner(true);
    const big = await partner(true);
    const unverified = await partner(false);
    const smallUnits = await units(2, small);
    const bigUnits = await units(3, big);
    const unverifiedUnits = await units(4, unverified);
    const loose = await units(4);
    const request = randomUUID();
    await repo.atomic(async (tx) => {
      await repo.insert({ id: request, tenant_id: 'test-' + request, application_id: null, catalog_id: catalogId,
        reference: request.slice(0, 8), organisation: 'Test buyer', email: 'buyer@example.test', requested: 7 }, true, tx);
      await repo.join(await repo.row(request, tx), tx);
    });
    await repo.atomic((tx) => repo.allocate(tx));

    expect(await repo.row(request)).toMatchObject({ offered: 7, waiting: 0 });
    expect(await held(bigUnits)).toBe(3);
    expect(await held(smallUnits)).toBe(2);
    expect(await held(loose)).toBe(2);
    expect(await held(unverifiedUnits)).toBe(0);
  });

  it('offers jobs only to verified installers of active, verified partners', async () => {
    const ready = await partner(true);
    const other = await partner(true);
    const unverified = await partner(false);
    const loner = await installerOf(null);
    const eligible = (await pool.eligible([ready.installer, other.installer, unverified.installer, loner])).map((i) => i.id);
    expect(eligible).toEqual([ready.installer.id, other.installer.id]);
  });
});
