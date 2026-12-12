import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { OnboardingStockHoldRepository } from '@auth/device-stock/infrastructure/persistence/onboarding-stock-hold.repository';
import { dbEnabled, getConfig, getOrm } from './helper';

describe.skipIf(!dbEnabled)('pay-first stock allocation (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  let repo: OnboardingStockHoldRepository;
  const settings = { db: getConfig(), persistence: { backend: 'mikro-orm' } };
  const run = (sql: string, params: unknown[] = []) => orm.em.getConnection().execute(sql, params);

  beforeAll(async () => {
    orm = await getOrm();
    await run(`create table if not exists fleet_devices (
      id varchar(64) primary key, imei varchar(64) not null unique, manufacturer varchar(128), model varchar(128), firmware_version varchar(64),
      tenant_id varchar(64) not null, status varchar(32), lifecycle_status varchar(32), vehicle_id varchar(64),
      hold_cause varchar(16), held_at timestamptz, assigned_at timestamptz,
      created_at timestamptz default now(), updated_at timestamptz default now()
    )`);
    repo = new OnboardingStockHoldRepository(settings as never);
  });
  afterAll(async () => { await orm?.close(); });

  async function catalogModel(units: number) {
    const id = randomUUID(), model = 'RACE-' + id.slice(0, 8);
    await run("insert into system_device_models(id,manufacturer,model,protocol_type,status,created_by_user_id) values(?,'TrackerKing',?,'tcp','supported','test')", [id, model]);
    for (let i = 0; i < units; i++) {
      const device = randomUUID(), imei = (BigInt('0x' + device.replaceAll('-', '')) % 10n ** 15n).toString().padStart(15, '0');
      await run("insert into fleet_devices(id,imei,manufacturer,model,tenant_id,status,lifecycle_status) values(?,?,'TrackerKing',?,?,'active','registered')", [device, imei, model, SYSTEM_TENANT_ID]);
    }
    return { id, model };
  }

  async function buyer(modelId: string, quantity: number) {
    const requestId = randomUUID(), applicationId = randomUUID();
    await run(`insert into device_stock_waitlist (id,tenant_id,application_id,reference,organisation,email,catalog_id,requested)
      values (?,?,?,?,?,?,?,?)`, [requestId, 'tenant-' + requestId, applicationId, 'APP-RACE', 'Racer', 'racer@example.test', modelId, quantity]);
    return { requestId, applicationId, reference: 'FPA-RACE-' + randomUUID() };
  }

  it('lets two concurrent confirmations claim each unit once, and records the loser as a shortfall', async () => {
    const m = await catalogModel(3);
    const first = await buyer(m.id, 2), second = await buyer(m.id, 2);
    const line = (requestId: string) => [{ requestId, modelId: m.id, manufacturer: 'TrackerKing', model: m.model, quantity: 2, replacement: false }];

    const [a, b] = await Promise.all([
      repo.allocatePaid(first.applicationId, first.reference, line(first.requestId)),
      repo.allocatePaid(second.applicationId, second.reference, line(second.requestId)),
    ]);

    expect(a.allocated + b.allocated).toBe(3);
    expect([...a.shortfalls, ...b.shortfalls].map((s) => s.short)).toEqual([1]);
    const [units] = await run(`select count(*)::int total, count(distinct u.device_id)::int devices from device_stock_offer_units u
      join device_stock_offers o on o.id = u.offer_id where o.initial_payment_reference in (?, ?) and u.state = 'paid'`, [first.reference, second.reference]) as { total: number; devices: number }[];
    expect(units).toEqual({ total: 3, devices: 3 });
    const [held] = await run("select count(*)::int n from fleet_devices where model = ? and hold_cause = 'stock_offer'", [m.model]) as { n: number }[];
    expect(held?.n).toBe(3);
  });

  it('runs once per payment reference, so a replayed webhook claims nothing more', async () => {
    const m = await catalogModel(4);
    const one = await buyer(m.id, 2);
    const line = [{ requestId: one.requestId, modelId: m.id, manufacturer: 'TrackerKing', model: m.model, quantity: 2, replacement: false }];
    const [first, replay] = await Promise.all([
      repo.allocatePaid(one.applicationId, one.reference, line),
      repo.allocatePaid(one.applicationId, one.reference, line),
    ]);
    expect([first.fresh, replay.fresh].sort()).toEqual([false, true]);
    const [held] = await run("select count(*)::int n from fleet_devices where model = ? and hold_cause = 'stock_offer'", [m.model]) as { n: number }[];
    expect(held?.n).toBe(2);
  });
});
