import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { MikroInstallerRepository } from '@auth/installation/infrastructure/persistence/mikro-installation.repositories';
import type { StoredInstaller } from '@auth/installation/domain/installer.repository';
import { DeviceOrderRepository } from '../../apps/auth/src/contexts/device-orders/infrastructure/device-order.repository';
import { DeviceOrderService } from '../../apps/auth/src/contexts/device-orders/application/device-order.service';
import { DEVICE_ORDER_STATES, DEVICE_ORDER_TRANSITIONS, canMove, type DeviceOrderState } from '../../apps/auth/src/contexts/device-orders/domain/device-order-state';
import { DeviceOrderError } from '../../apps/auth/src/contexts/device-orders/domain/device-order-errors';
import { StubPaymentGateway } from '../../apps/auth/src/contexts/payments/stub.gateway';
import { DeviceOrderFulfilment } from '../../apps/auth/src/contexts/device-orders/application/device-order-fulfilment';
import { DeviceOrderSwaps } from '../../apps/auth/src/contexts/device-orders/application/device-order-swaps';
import { SignupDeviceOrders } from '../../apps/auth/src/contexts/device-orders/application/signup-device-orders';
import { DeviceOrderWaitlist } from '../../apps/auth/src/contexts/device-orders/application/device-order-waitlist';
import { StockInstallationRepository } from '../../apps/auth/src/contexts/device-stock/infrastructure/persistence/stock-installation.repository';
import type { FleetSyncCall } from '../../apps/auth/src/contexts/fleet-sync/domain/fleet-sync-call';
import { dbEnabled, getConfig, getOrm } from './helper';

describe.skipIf(!dbEnabled)('pay-first device orders (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const config = { db: getConfig(), persistence: { backend: 'mikro-orm' }, payment: { demoMode: false, deviceOrderProvider: 'stub' } };
  const run = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => orm.em.getConnection().execute(sql, params) as Promise<T[]>;
  const repo = new DeviceOrderRepository(config as never);
  const stub = new StubPaymentGateway(config as never);
  const purchases: string[] = [];
  const pricing = {
    chargesFor: async (_tenant: string, quantity: number) => ({ totalKobo: quantity * 1000 }),
    recordStockPurchase: async (_tx: unknown, p: { reference: string }) => { purchases.push(p.reference); },
    activateFirstStockPurchase: async () => undefined,
  };
  const service = new DeviceOrderService(repo, pricing as never, stub);
  const synced: FleetSyncCall[] = [];
  const mails: { recipient: string; content: string }[] = [];
  const fleet = { run: async (call: FleetSyncCall) => { synced.push(call); } };
  new DeviceOrderFulfilment(repo, service, fleet as never, { notify: async (n: { recipient: string; content: string }) => { mails.push(n); } } as never);
  const swaps = new DeviceOrderSwaps(repo, service, fleet as never);
  const installers = new MikroInstallerRepository(config as never);
  let lagos: string;
  let kano: string;

  beforeAll(async () => {
    orm = await getOrm();
    await run(`create table if not exists fleet_devices (
      id varchar(64) primary key, imei varchar(64) not null unique, manufacturer varchar(128), model varchar(128), firmware_version varchar(64),
      tenant_id varchar(64) not null, status varchar(32), lifecycle_status varchar(32), vehicle_id varchar(64),
      hold_cause varchar(16), held_at timestamptz, assigned_at timestamptz, created_at timestamptz default now(), updated_at timestamptz default now()
    )`);
    await run('alter table fleet_devices add column if not exists hold_reason text');
    lagos = randomUUID();
    kano = randomUUID();
    await run(`insert into pickup_locations(id, state, area, name) values (?, 'Lagos', 'Ikeja', 'Ikeja store'), (?, 'Kano', 'Nassarawa', 'Kano store')`, [lagos, kano]);
  });
  afterAll(async () => { await orm?.close(); });

  async function catalog() {
    const id = randomUUID();
    const model = 'PF-' + id.slice(0, 8);
    await run(`insert into system_device_models(id, manufacturer, model, protocol_type, status, created_by_user_id)
      values (?, 'PayFirst', ?, 'tcp', 'supported', 'test')`, [id, model]);
    return { id, model };
  }

  async function partner(m: { id: string; model: string }, areas: string[], verified = true) {
    const id = randomUUID();
    await run(`insert into device_partners (id, company_name, contact_name, email, phone_number, status)
      values (?, 'Partner', 'Contact', ?, '+2348000000000', 'active')`, [id, `p-${id}@example.test`]);
    if (verified) await run("insert into kyc_records (subject_type, subject_id, status) values ('partner', ?, 'verified')", [id]);
    const modelId = randomUUID();
    await run(`insert into device_partner_models (id, partner_id, catalog_id, brand, manufacturer, model, device_type, status)
      values (?, ?, ?, 'PayFirst', 'PayFirst', ?, 'Tracker', 'approved')`, [modelId, id, m.id, m.model]);
    const installerId = randomUUID();
    const installer: StoredInstaller = {
      id: installerId, userId: randomUUID(), partnerId: id, code: 'INS-' + installerId.slice(0, 6), firstName: 'Test', lastName: 'Installer',
      fullName: 'Test Installer', email: `i-${installerId}@example.test`, phoneNumber: '+2348000000000', team: 'Test', state: areas[0] ?? 'Lagos',
      city: 'City', serviceAreas: areas, capabilities: ['device_installation'], photoKey: null, notificationPreferences: null, displayPreferences: null,
      status: 'active', maxActiveJobs: 3, lastActivityAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    await installers.save(installer);
    await run("insert into kyc_records (subject_type, subject_id, status) values ('installer', ?, 'verified')", [installerId]);
    return { id, modelId };
  }

  let clock = Date.parse('2026-01-01T00:00:00Z');
  async function units(m: { model: string }, count: number, owner?: { id: string; modelId: string }) {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      const imei = (BigInt('0x' + id.replaceAll('-', '')) % 10n ** 15n).toString().padStart(15, '0');
      clock += 60_000;
      await run(`insert into fleet_devices(id, imei, manufacturer, model, tenant_id, status, lifecycle_status, created_at)
        values (?, ?, 'PayFirst', ?, ?, 'active', 'registered', ?)`, [id, imei, m.model, SYSTEM_TENANT_ID, new Date(clock)]);
      if (owner) {
        await run(`insert into device_partner_restocks (id, partner_id, partner_model_id, imei, sim_number, status)
          values (?, ?, ?, ?, '2348000000000', 'approved')`, [randomUUID(), owner.id, owner.modelId, imei]);
      }
      ids.push(id);
    }
    return ids;
  }

  const customer = () => ({ tenantId: 'tenant-' + randomUUID(), email: 'buyer@example.test' });
  const order = (m: { id: string }, quantity: number, pickup = lagos) =>
    ({ modelId: m.id, quantity, pickupLocationId: pickup, expectedAmountKobo: quantity * 1000 });
  const stateOf = async (id: string) => (await repo.find(id))!.state;
  const unitsOf = async (id: string) => (await repo.units([id])).map((u) => u.device_id).sort();
  const pay = (id: string) => stub.set(id, { state: 'paid' }).then(() => service.verify(id));
  const age = (id: string, minutes: number) => run(`update device_orders set reserved_at = now() - make_interval(mins => ?) where id = ?`, [minutes, id]);
  const code = async (work: Promise<unknown>) => work.then(() => null, (e: unknown) => e instanceof DeviceOrderError ? e.code : String(e));

  describe('database guard', () => {
    // The shortest legal path from reserved to each state, so every state can be reached in SQL.
    const paths = new Map<DeviceOrderState, DeviceOrderState[]>([['reserved', []]]);
    const queue: DeviceOrderState[] = ['reserved'];
    while (queue.length) {
      const from = queue.shift()!;
      for (const to of DEVICE_ORDER_TRANSITIONS[from]) {
        if (!paths.has(to)) { paths.set(to, [...paths.get(from)!, to]); queue.push(to); }
      }
    }
    const pairs = DEVICE_ORDER_STATES.flatMap((from) => DEVICE_ORDER_STATES.filter((to) => to !== from).map((to) => [from, to] as const));

    async function rawOrder(m: { id: string; model: string }) {
      const id = `ORD-${randomUUID()}`;
      await run(`insert into device_orders(id, tenant_id, catalog_id, manufacturer, model, quantity, email, organisation, state, amount_kobo)
        values (?, 'tenant-raw', ?, 'PayFirst', ?, 1, 'raw@example.test', 'Raw', 'reserved', 1000)`, [id, m.id, m.model]);
      return id;
    }
    const step = (id: string, to: string, reason: string | null = 'test') => orm.em.fork().transactional(async (tx) => {
      if (reason) await tx.execute(`select set_config('device_order.reason', ?, true)`, [reason]);
      await tx.execute('update device_orders set state = ? where id = ?', [to, id]);
    });

    it.each(pairs)('%s -> %s is refused by the database unless allowed', async (from, to) => {
      const m = await catalog();
      const id = await rawOrder(m);
      for (const s of paths.get(from)!) await step(id, s);
      const result = await step(id, to).then(() => 'moved', (e: unknown) => String(e));
      if (canMove(from, to)) expect(result).toBe('moved');
      else expect(result).toContain(`cannot move from ${from} to ${to}`);
    });

    it('logs every move with from, to, reason and time, and refuses a move with no reason, a non-reserved start or a delete', async () => {
      const m = await catalog();
      const id = await rawOrder(m);
      expect(String(await step(id, 'paying', null).catch((e: unknown) => e))).toContain('needs a reason');
      await step(id, 'paying', 'provider says in progress');
      await step(id, 'paid', 'provider says paid');
      const log = await repo.transitions(id);
      expect(log.map((l) => [l.from_state, l.to_state, l.reason])).toEqual([
        [null, 'reserved', 'created'], ['reserved', 'paying', 'provider says in progress'], ['paying', 'paid', 'provider says paid']]);
      expect(log.every((l) => !Number.isNaN(Date.parse(String(l.at))))).toBe(true);
      const bad = run(`insert into device_orders(id, tenant_id, catalog_id, manufacturer, model, quantity, email, organisation, state, amount_kobo)
        values (?, 't', ?, 'PayFirst', ?, 1, 'e', 'o', 'paid', 1000)`, [`ORD-${randomUUID()}`, m.id, m.model]);
      await expect(bad).rejects.toThrow(/starts reserved/);
      await expect(run('delete from device_orders where id = ?', [id])).rejects.toThrow(/never deleted/);
    });
  });

  it('gives the last units to one of two customers paying at once, and refuses the other with how many are left', async () => {
    const m = await catalog();
    await units(m, 3);
    const results = await Promise.all([1, 2].map(() => code(service.create(customer(), order(m, 2)))));
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(results.filter((r) => r === 'NOT_ENOUGH_STOCK')).toHaveLength(1);
    const refusal = await service.create(customer(), order(m, 2)).catch((e: DeviceOrderError) => e);
    expect(refusal).toMatchObject({ code: 'NOT_ENOUGH_STOCK', extra: { available: 1, requested: 2 } });
  });

  it('counts reserved units as unavailable without naming the buyer, and frees them when the reservation expires', async () => {
    const m = await catalog();
    await units(m, 2);
    const first = (await service.create(customer(), order(m, 2))).order;
    expect(first.state).toBe('reserved');
    const view = (await service.stock('any-tenant', lagos)).models.find((x) => x.modelId === m.id)!;
    expect(view).toEqual({ modelId: m.id, manufacturer: 'PayFirst', model: m.model, available: 0, unitPriceKobo: 1000 });
    expect(await code(service.create(customer(), order(m, 1)))).toBe('NOT_ENOUGH_STOCK');
    await age(first.id, 16);
    expect((await service.stock('any-tenant', lagos)).models.find((x) => x.modelId === m.id)!.available).toBe(2);
    await service.expireDue();
    expect(await stateOf(first.id)).toBe('expired');
    expect((await service.create(customer(), order(m, 2))).order.state).toBe('reserved');
  });

  it('keeps a paying order for an hour from its reservation, then expires it', async () => {
    const m = await catalog();
    await units(m, 1);
    const o = (await service.create(customer(), order(m, 1))).order;
    await stub.set(o.id, { state: 'in_progress' });
    await service.verify(o.id);
    expect(await stateOf(o.id)).toBe('paying');
    await age(o.id, 30);
    await service.expireDue();
    expect(await stateOf(o.id)).toBe('paying');
    expect(await code(service.create(customer(), order(m, 1)))).toBe('NOT_ENOUGH_STOCK');
    await age(o.id, 61);
    await service.expireDue();
    expect(await stateOf(o.id)).toBe('expired');
  });

  it('allocates on payment: the ready partner with most units first, its oldest units first, never an unverified partner', async () => {
    const m = await catalog();
    const unverified = await partner(m, ['Lagos'], false);
    await units(m, 5, unverified);
    const big = await partner(m, ['Lagos']);
    const bigUnits = await units(m, 3, big);
    const small = await partner(m, ['Lagos']);
    await units(m, 2, small);
    await units(m, 2);
    const o = (await service.create(customer(), order(m, 2))).order;
    await pay(o.id);
    expect(await stateOf(o.id)).toBe('allocated');
    expect(await unitsOf(o.id)).toEqual(bigUnits.slice(0, 2).sort());
    const held = await run<{ hold_cause: string }>(`select hold_cause from fleet_devices where id in (?, ?)`, bigUnits.slice(0, 2));
    expect(held.map((h) => h.hold_cause)).toEqual(['stock_offer', 'stock_offer']);
    expect(purchases).toContain(o.id);
    expect((await service.stock('t', lagos)).models.find((x) => x.modelId === m.id)!.available).toBe(5);
  });

  it('only sells a partner unit where its installer works, and keeps a Kano reservation fillable when Lagos pays', async () => {
    const m = await catalog();
    const lagosPartner = await partner(m, ['Lagos']);
    const partnerUnits = await units(m, 1, lagosPartner);
    const loose = await units(m, 1);
    expect((await service.stock('t', kano)).models.find((x) => x.modelId === m.id)!.available).toBe(1);
    const kanoOrder = (await service.create(customer(), order(m, 1, kano))).order;
    const lagosOrder = (await service.create(customer(), order(m, 1, lagos))).order;
    await pay(lagosOrder.id);
    expect(await unitsOf(lagosOrder.id)).toEqual(partnerUnits);
    await pay(kanoOrder.id);
    expect(await unitsOf(kanoOrder.id)).toEqual(loose);
  });

  it('treats duplicate confirmations as one: a single paid move and a single allocation', async () => {
    const m = await catalog();
    await units(m, 4);
    const o = (await service.create(customer(), order(m, 2))).order;
    await stub.set(o.id, { state: 'paid' });
    const paid = { state: 'paid' as const, amountKobo: 2000, currency: 'NGN', reason: 'webhook' };
    await Promise.all([service.report(o.id, paid), service.report(o.id, paid), service.verify(o.id)]);
    expect(await stateOf(o.id)).toBe('allocated');
    expect(await unitsOf(o.id)).toHaveLength(2);
    const log = await repo.transitions(o.id);
    expect(log.filter((l) => l.to_state === 'paid')).toHaveLength(1);
    expect(log.filter((l) => l.to_state === 'allocated')).toHaveLength(1);
  });

  it('serialises a payment and the expiry arriving together: the late payment is still honoured once', async () => {
    const m = await catalog();
    await units(m, 2);
    const o = (await service.create(customer(), order(m, 2))).order;
    await age(o.id, 16);
    await stub.set(o.id, { state: 'paid' });
    await Promise.all([service.expireDue(), service.verify(o.id), service.expire(o.id)]);
    expect(await stateOf(o.id)).toBe('allocated');
    expect((await repo.transitions(o.id)).map((l) => l.to_state)).toEqual(['reserved', 'expired', 'paid_late', 'allocated']);
    expect(await unitsOf(o.id)).toHaveLength(2);
  });

  it('refunds a late payment when its units have gone to someone else', async () => {
    const m = await catalog();
    await units(m, 2);
    const late = (await service.create(customer(), order(m, 2))).order;
    await age(late.id, 16);
    await service.expireDue();
    const other = (await service.create(customer(), order(m, 2))).order;
    await pay(late.id);
    expect(await stateOf(late.id)).toBe('refunding');
    expect((await repo.find(late.id))!.refund_kobo).toBe('2000');
    expect(await unitsOf(late.id)).toEqual([]);
    await pay(other.id);
    expect(await stateOf(other.id)).toBe('allocated');
  });

  it('refunds a payment for the wrong amount instead of allocating', async () => {
    const m = await catalog();
    await units(m, 1);
    const o = (await service.create(customer(), order(m, 1))).order;
    await stub.set(o.id, { state: 'paid', paidKobo: 500 });
    await service.verify(o.id);
    expect(await stateOf(o.id)).toBe('refunding');
    expect(await unitsOf(o.id)).toEqual([]);
  });

  it('fails a cancelled payment and lets the customer start a new order', async () => {
    const m = await catalog();
    await units(m, 1);
    const buyer = customer();
    const o = (await service.create(buyer, order(m, 1))).order;
    expect(await code(service.create(buyer, order(m, 1)))).toBe('ORDER_IN_PROGRESS');
    await stub.set(o.id, { state: 'cancelled' });
    await service.verify(o.id);
    expect(await stateOf(o.id)).toBe('failed');
    expect((await service.create(buyer, order(m, 1))).order.state).toBe('reserved');
  });

  it('refuses a price the customer did not see', async () => {
    const m = await catalog();
    await units(m, 1);
    const refusal = await service.create(customer(), { ...order(m, 1), expectedAmountKobo: 999 }).catch((e: DeviceOrderError) => e);
    expect(refusal).toMatchObject({ code: 'PRICE_CHANGED', extra: { amountKobo: 1000 } });
  });
  describe('after payment', () => {
    async function paidOrder(count = 2, spare = 2) {
      const m = await catalog();
      const p = await partner(m, ['Lagos']);
      const ids = await units(m, count + spare, p);
      const buyer = customer();
      const created = (await service.create(buyer, order(m, count))).order;
      await pay(created.id);
      return { m, p, ids, buyer, id: created.id, picked: await unitsOf(created.id) };
    }
    const callsFor = (id: string) => synced.filter((c) => ('orderId' in c && c.orderId === id) || (c.kind === 'paid-order' && c.requestId === id));
    const holdOf = async (id: string) => (await run<{ tenant_id: string; hold_cause: string | null }>('select tenant_id, hold_cause from fleet_devices where id = ?', [id]))[0];
    const swap = (p: { id: string }, id: string, deviceId: string, replacementDeviceId: string) =>
      swaps.swap(p.id, 'partner-user', { orderId: id, deviceId, replacementDeviceId, reason: 'test' });

    it('moves the units to the customer, records a paid request in fleet and tells the partner which units', async () => {
      const { p, buyer, id, picked } = await paidOrder();
      const calls = callsFor(id);
      expect(calls.find((c) => c.kind === 'transfer-units')).toMatchObject({ tenantId: buyer.tenantId, orderId: id });
      expect([...(calls.find((c) => c.kind === 'transfer-units') as { deviceIds: string[] }).deviceIds].sort()).toEqual(picked);
      expect(calls.find((c) => c.kind === 'paid-order')).toMatchObject({ order: { tenantId: buyer.tenantId, quantity: 2 } });
      const imeis = (await repo.units([id])).map((u) => u.imei);
      const mail = mails.find((x) => x.recipient === `p-${p.id}@example.test`)!;
      for (const imei of imeis) expect(mail.content).toContain(imei);
      expect((await run<{ handed_over_at: Date | null }>('select handed_over_at from device_orders where id = ?', [id]))[0].handed_over_at).not.toBeNull();
    });

    it('swaps a held unit for the partner\'s own free unit of the same model and puts the old one back in stock', async () => {
      const { p, ids, id, picked } = await paidOrder();
      const spares = ids.filter((u) => !picked.includes(u));
      expect((await swaps.replacements(p.id, id, picked[0])).units.map((r) => r.deviceId).sort()).toEqual(spares.sort());
      expect((await swaps.list(p.id)).orders).toMatchObject([{ id, state: 'allocated', quantity: 2, customer: { name: expect.any(String) },
        units: expect.arrayContaining([expect.objectContaining({ deviceId: picked[0], installationStarted: false, swappable: true })]) }]);
      const spare = spares[0];
      const result = await swap(p, id, picked[0], spare);
      expect(await unitsOf(id)).toEqual([picked[1], spare].sort());
      expect(await holdOf(picked[0])).toMatchObject({ tenant_id: SYSTEM_TENANT_ID, hold_cause: null });
      expect(await holdOf(spare)).toMatchObject({ hold_cause: 'stock_offer' });
      expect(result.order!.units.map((u) => u.deviceId).sort()).toEqual([picked[1], spare].sort());
      expect(await swaps.swaps(id)).toHaveLength(1);
      expect(synced.at(-1)).toMatchObject({ kind: 'transfer-units', deviceIds: [spare], orderId: id });
      expect((await repo.find(id))!.quantity).toBe(2);
    });

    it('refuses another partner\'s unit, another model and a unit not in the partner\'s orders', async () => {
      const { m, p, id, picked } = await paidOrder();
      const other = await partner(m, ['Lagos']);
      const [theirs] = await units(m, 1, other);
      const m2 = await catalog();
      const [otherModel] = await units(m2, 1, await partner(m2, ['Lagos']));
      expect(await code(swap(p, id, picked[0], theirs))).toBe('INVALID_REPLACEMENT');
      expect(await code(swap(p, id, picked[0], otherModel))).toBe('INVALID_REPLACEMENT');
      expect(await code(swap(p, id, picked[0], picked[1]))).toBe('REPLACEMENT_UNAVAILABLE');
      expect(await code(swap(other, id, picked[0], theirs))).toBe('ORDER_NOT_FOUND');
      expect(await unitsOf(id)).toEqual(picked);
    });

    it('after the move to the customer, returns the old unit, sends the new one and updates a booked job', async () => {
      const { p, ids, buyer, id, picked } = await paidOrder();
      await run(`update fleet_devices set tenant_id = ?, hold_cause = null, lifecycle_status = 'assignable' where id in (?, ?)`, [buyer.tenantId, ...picked]);
      const booking = new StockInstallationRepository();
      const tx = orm.em.fork();
      expect(await booking.paidOffer(tx, id, buyer.tenantId, id)).toMatchObject({ id, quantity: 2, order_id: null });
      expect((await booking.installableDevices(tx, id, buyer.tenantId)).map((d) => d.id).sort()).toEqual(picked);
      expect(await booking.partnersOf(tx, buyer.tenantId, id, id)).toEqual([p.id]);
      expect(await booking.paidBatches(tx, buyer.tenantId, id)).toMatchObject([{ id, assigned: 2 }]);
      const job = await bookJob(buyer.tenantId, id, picked[0], 'scheduled');
      const spare = ids.find((u) => !picked.includes(u))!;
      synced.length = 0;
      await swap(p, id, picked[0], spare);
      expect(synced).toEqual([
        { kind: 'return-units', tenantId: buyer.tenantId, deviceIds: [picked[0]] },
        { kind: 'transfer-units', tenantId: buyer.tenantId, deviceIds: [spare], orderId: id },
      ]);
      expect((await run<{ fleet_device_id: string }>('select fleet_device_id from installation_device_assignments where order_id = ?', [job]))[0].fleet_device_id).toBe(spare);
    });

    it('refuses a swap once installation started on the unit', async () => {
      const { p, ids, buyer, id, picked } = await paidOrder();
      await bookJob(buyer.tenantId, id, picked[0], 'in_progress');
      expect((await swaps.list(p.id, 'allocated', id)).orders[0].units.find((u) => u.deviceId === picked[0])).toMatchObject({ installationStarted: true, swappable: false });
      expect(await code(swap(p, id, picked[0], ids.find((u) => !picked.includes(u))!))).toBe('INSTALLATION_STARTED');
      expect(await unitsOf(id)).toEqual(picked);
    });

    it('lets only one of two swaps of the same unit through', async () => {
      const { p, ids, id, picked } = await paidOrder(1, 2);
      const [a, b] = ids.filter((u) => !picked.includes(u));
      const results = await Promise.all([code(swap(p, id, picked[0], a)), code(swap(p, id, picked[0], b))]);
      expect(results.sort((x, y) => String(x).localeCompare(String(y)))).toEqual(['UNIT_ALREADY_SWAPPED', null].sort((x, y) => String(x).localeCompare(String(y))));
      expect(await unitsOf(id)).toHaveLength(1);
      expect(await swaps.swaps(id)).toHaveLength(1);
    });

    async function bookJob(tenantId: string, orderId: string, deviceId: string, status: string) {
      const jobId = randomUUID();
      await run(`insert into installation_orders(id, order_number, tenant_id, scheduled_date, time_slot, address_line, city, state, site_contact_name,
          site_contact_phone, status, stock_offer_id, stock_installation)
        values (?, ?, ?, now(), 'morning', '1 Road', 'Ikeja', 'Lagos', 'Site', '+2348000000000', ?, ?, ?::jsonb)`,
      [jobId, 'INS-' + jobId.slice(0, 8), tenantId, status, orderId, JSON.stringify({ requestId: orderId })]);
      await run(`insert into installation_device_assignments(id, order_id, device_index, vehicle_id, fleet_device_id) values (?, ?, 0, 'vehicle-1', ?)`,
        [randomUUID(), jobId, deviceId]);
      return jobId;
    }
  });

  describe('sign-up orders', () => {
    const signup = new SignupDeviceOrders(repo);
    const application = () => ({ applicationId: 'APP-' + randomUUID(), reference: 'PAY-' + randomUUID() });
    const reserve = (a: { applicationId: string; reference: string }, lines: { modelId: string; quantity: number }[]) =>
      repo.transaction((tx) => signup.reserve(tx, { ...a, email: 'applicant@example.test', organisation: 'Applicant', pickupLocationId: lagos,
        amountKobo: lines.reduce((n, l) => n + l.quantity * 1000, 0), deviceCount: lines.reduce((n, l) => n + l.quantity, 0), lines }));
    const claim = (a: { applicationId: string; reference: string }, modelId: string, quantity: number) => repo.transaction(async (tx) => {
      const ids = await signup.take(tx, a.applicationId, a.reference, modelId, quantity);
      await signup.finish(tx, a.reference, new Map([[modelId, ids.length]]));
      return ids;
    });

    it('counts an existing customer reservation and refuses a sign-up with every short line', async () => {
      const [m, other] = [await catalog(), await catalog()];
      await units(m, 3);
      await units(other, 1);
      await service.create(customer(), order(m, 2));
      const a = application();
      const refusal = await reserve(a, [{ modelId: m.id, quantity: 2 }, { modelId: other.id, quantity: 2 }]).catch((e: DeviceOrderError) => e);
      expect(refusal).toMatchObject({ code: 'NOT_ENOUGH_STOCK' });
      expect((refusal as DeviceOrderError).extra).toEqual({ lines: expect.arrayContaining([
        { modelId: m.id, available: 1, requested: 2 }, { modelId: other.id, available: 1, requested: 2 }]) });
      expect(await signup.forApplication(a.applicationId)).toEqual([]);
      await reserve(a, [{ modelId: m.id, quantity: 1 }]);
      expect(await code(service.create(customer(), order(m, 1)))).toBe('NOT_ENOUGH_STOCK');
    });

    it('allocates a paid sign-up once, however often the payment is confirmed, and drops it from the waitlist', async () => {
      const m = await catalog();
      const ids = await units(m, 2);
      const a = application();
      await run(`insert into device_order_waitlist(id, application_id, catalog_id, quantity, email, organisation) values (?, ?, ?, 2, 'a@example.test', 'A')`,
        ['WL-' + randomUUID(), a.applicationId, m.id]);
      await reserve(a, [{ modelId: m.id, quantity: 2 }]);
      await signup.started(a.reference);
      await Promise.all([signup.settle(a.reference, 'paid', 'test'), signup.settle(a.reference, 'paid', 'test')]);
      const [paid] = await signup.forApplication(a.applicationId);
      expect(paid!.state).toBe('paid');
      expect((await claim(a, m.id, 2)).sort()).toEqual(ids.sort());
      expect(await stateOf(paid!.id)).toBe('allocated');
      expect(await run('select left_at is not null gone from device_order_waitlist where application_id = ?', [a.applicationId])).toEqual([{ gone: true }]);
    });

    it('sends a late sign-up payment whose units went to someone else to refunding for the missing part', async () => {
      const m = await catalog();
      await units(m, 2);
      const a = application();
      await reserve(a, [{ modelId: m.id, quantity: 2 }]);
      const [mine] = await signup.forApplication(a.applicationId);
      await age(mine!.id, 16);
      const rival = (await service.create(customer(), order(m, 1))).order;
      await pay(rival.id);
      await signup.settle(a.reference, 'paid', 'test');
      expect(await stateOf(mine!.id)).toBe('paid_late');
      expect(await claim(a, m.id, 2)).toHaveLength(1);
      expect(await repo.find(mine!.id)).toMatchObject({ state: 'refunding', refund_kobo: '1000' });
    });
  });

  describe('waitlist', () => {
    const notices: { recipient: string; content: string }[] = [];
    const events: string[] = [];
    const waitlist = new DeviceOrderWaitlist(repo, service, { app: { tenantAppUrl: 'https://customer.example.test' }, eventSigningSecret: '' } as never,
      { notify: async (n: { recipient: string; content: string }) => { notices.push(n); } } as never,
      { publish: async (subject: string) => { events.push(subject); } } as never);
    const waiter = () => ({ tenantId: 'tenant-' + randomUUID(), email: `w-${randomUUID()}@example.test` });

    it('refuses to wait while stock is free or twice for one model, and lets a customer leave', async () => {
      const m = await catalog();
      await units(m, 1);
      const w = waiter();
      expect(await code(waitlist.join(w, { modelId: m.id, quantity: 1, pickupLocationId: lagos }))).toBe('STOCK_AVAILABLE');
      const entry = await waitlist.join(w, { modelId: m.id, quantity: 2, pickupLocationId: lagos });
      expect(entry).toMatchObject({ modelId: m.id, quantity: 2, pickup: { id: lagos, state: 'Lagos' }, notifiedAt: null });
      const again = await waitlist.join(w, { modelId: m.id, quantity: 3, pickupLocationId: lagos }).catch((e: DeviceOrderError) => e);
      expect(again).toMatchObject({ code: 'ALREADY_WAITING', extra: { id: entry.id } });
      expect((await waitlist.list(w.tenantId)).entries.map((e) => e.id)).toEqual([entry.id]);
      await waitlist.leave(w.tenantId, entry.id);
      expect(await code(waitlist.leave(w.tenantId, entry.id))).toBe('ORDER_NOT_FOUND');
      expect((await waitlist.list(w.tenantId)).entries).toEqual([]);
    });

    it('tells waiting customers in joining order, skips one who does not fit, holds nothing, and drops a customer once their order is allocated', async () => {
      const m = await catalog();
      const [first, big, small] = [waiter(), waiter(), waiter()];
      const entries = [];
      for (const [w, q] of [[first, 1], [big, 3], [small, 1]] as const) entries.push(await waitlist.join(w, { modelId: m.id, quantity: q, pickupLocationId: lagos }));
      await units(m, 2);
      await waitlist.notifyDue();
      await waitlist.notifyDue();
      expect(notices.filter((n) => [first.email, big.email, small.email].includes(n.recipient)).map((n) => n.recipient)).toEqual([first.email, small.email]);
      expect(events).toEqual(expect.arrayContaining([`tm.${first.tenantId}.device_order.stock_available`, `tm.${small.tenantId}.device_order.stock_available`]));
      expect((await service.stock(big.tenantId, lagos)).models.find((x) => x.modelId === m.id)!.available).toBe(2);
      const bought = (await service.create(small, order(m, 1))).order;
      await pay(bought.id);
      expect(await stateOf(bought.id)).toBe('allocated');
      expect((await waitlist.list(small.tenantId)).entries).toEqual([]);
      expect((await waitlist.list(first.tenantId)).entries).toMatchObject([{ id: entries[0]!.id, notifiedAt: expect.anything() }]);
    });
  });
});
