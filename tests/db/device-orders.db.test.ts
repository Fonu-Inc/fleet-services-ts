import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_TENANT_ID } from '@shared/identity';
import { MikroInstallationOrderRepository, MikroInstallerRepository } from '@auth/installation/infrastructure/persistence/mikro-installation.repositories';
import { InstallerAssignmentService } from '@auth/installation/application/services/installer-assignment.service';
import { DeviceStockWaitlistRepository } from '@auth/device-stock/infrastructure/persistence/device-stock-waitlist.repository';
import { StockInstallationService } from '@auth/device-stock/application/services/stock-installation.service';
import { lagosToday } from '@shared/devices';
import { DevicePartnerRepository } from '@auth/device-partner/infrastructure/device-partner.repository';
import { SqlInstallerPool } from '@auth/device-partner/infrastructure/sql-installer-pool';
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
import { fleetSync, sqlFleetSetupRequests, sqlFleetStock } from './fleet-stock.fake';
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

  describe('choosing again after the trackers ran out', () => {
    async function soldOut(count = 2) {
      const m = await catalog();
      await units(m, count);
      const buyer = customer();
      const late = (await service.create(buyer, order(m, count))).order;
      await age(late.id, 16);
      await service.expireDue();
      const rival = (await service.create(customer(), order(m, count))).order;
      await pay(late.id);
      return { m, buyer, late, rival };
    }

    it('keeps a late payment on the order and asks the customer to choose again, with no refund', async () => {
      const { buyer, late, rival } = await soldOut();
      expect(await repo.find(late.id)).toMatchObject({ state: 'choosing', missing_quantity: 2, refund_kobo: null });
      expect((await repo.transitions(late.id)).map((l) => l.to_state)).toEqual(['reserved', 'expired', 'paid_late', 'choosing']);
      expect(await unitsOf(late.id)).toEqual([]);
      expect(await service.view(late.id, buyer.tenantId)).toMatchObject({ state: 'choosing', missingQuantity: 2, waiting: false, refund: null });
      expect(mails.find((x) => x.recipient === buyer.email && x.content.includes(late.id))?.content).toContain('stays on the order');
      await pay(rival.id);
      expect(await stateOf(rival.id)).toBe('allocated');
    });

    it('allocates any model in stock for the same number, with nothing more to pay, in one go', async () => {
      const { buyer, late } = await soldOut();
      const other = await catalog();
      const ids = await units(other, 3);
      const chosen = await service.choose(buyer.tenantId, late.id, { modelId: other.id });
      expect(chosen).toMatchObject({ state: 'allocated', modelId: other.id, model: other.model, quantity: 2, missingQuantity: 0, amountKobo: 2000 });
      expect(await unitsOf(late.id)).toEqual(ids.slice(0, 2).sort());
      expect(purchases).toContain(late.id);
      expect(synced.find((c) => c.kind === 'transfer-units' && c.orderId === late.id)).toMatchObject({ tenantId: buyer.tenantId });
      expect(await code(service.choose(buyer.tenantId, late.id, { modelId: other.id }))).toBe('NOTHING_TO_CHOOSE');
      expect(await code(service.choose(customer().tenantId, late.id, { modelId: other.id }))).toBe('ORDER_NOT_FOUND');
    });

    it('keeps the customer choosing when the chosen model has just run out', async () => {
      const { buyer, late } = await soldOut();
      const other = await catalog();
      await units(other, 2);
      const taker = (await service.create(customer(), order(other, 1))).order;
      await pay(taker.id);
      const refused = await service.choose(buyer.tenantId, late.id, { modelId: other.id }).catch((e: DeviceOrderError) => e);
      expect(refused).toMatchObject({ code: 'NOT_ENOUGH_STOCK', extra: { available: 1, requested: 2 } });
      expect(await stateOf(late.id)).toBe('choosing');
    });

    it('gives the last units to one of two paid customers choosing at once', async () => {
      const [a, b] = [await soldOut(1), await soldOut(1)];
      const other = await catalog();
      await units(other, 1);
      const results = await Promise.all([a, b].map((x) => code(service.choose(x.buyer.tenantId, x.late.id, { modelId: other.id }))));
      expect([...results].sort()).toEqual(['NOT_ENOUGH_STOCK', null].sort());
      expect([await stateOf(a.late.id), await stateOf(b.late.id)].sort()).toEqual(['allocated', 'choosing']);
    });

    it('changes nothing when the payment confirmation repeats while choosing', async () => {
      const { buyer, late } = await soldOut();
      await pay(late.id);
      await service.report(late.id, { state: 'paid', amountKobo: 2000, currency: 'NGN', reason: 'repeated callback' });
      expect(await stateOf(late.id)).toBe('choosing');
      expect((await repo.transitions(late.id)).filter((l) => l.to_state === 'choosing')).toHaveLength(1);
      expect(mails.filter((x) => x.recipient === buyer.email && x.content.includes(late.id))).toHaveLength(1);
    });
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
    it('books the installation of an allocated order with an installer of the partner whose units it holds, once', async () => {
      await run(`create table if not exists fleet_device_setup_requests (
        id varchar(64) primary key, tenant_id varchar(64), status varchar(32), preferred_date varchar(32), vehicle_id varchar(64),
        pickup_location_id varchar(64), updated_at timestamptz, timeline jsonb default '[]')`);
      await run("alter table fleet_device_setup_requests add column if not exists preferred_date varchar(32), add column if not exists vehicle_id varchar(64), add column if not exists pickup_location_id varchar(64)");
      await run(`create table if not exists fleet_vehicles (id varchar(64) primary key, tenant_id varchar(64), plate_number varchar(64), make varchar(64),
        model varchar(128), year int, vin varchar(32), type varchar(32), status varchar(16))`);
      await run('alter table fleet_vehicles add column if not exists papers_required boolean not null default false');
      const cfg = { ...config, app: { tenantAppUrl: 'https://customer.example.test' }, fleet: { installerMaxScheduledJobs: 3 } };
      const setupRequests = sqlFleetSetupRequests(run);
      const sync = fleetSync(cfg, sqlFleetStock(run), setupRequests);
      const jobs = new MikroInstallationOrderRepository(cfg as never, sync);
      const notify = async () => {};
      const installation = new StockInstallationService(new DeviceStockWaitlistRepository(cfg as never, setupRequests, sync), installers, jobs,
        new InstallerAssignmentService(installers, jobs, cfg as never, new SqlInstallerPool(new DevicePartnerRepository(cfg as never))), { notify } as never, cfg as never, new StockInstallationRepository());
      const other = await partner(await catalog(), ['Lagos']);
      const { p, buyer, id, picked } = await paidOrder(2, 0);
      await run(`update fleet_devices set tenant_id = ? where id in (?, ?)`, [buyer.tenantId, ...picked]);
      await run(`insert into fleet_device_setup_requests (id, tenant_id, status, pickup_location_id) values (?, ?, 'paid', ?)`, [id, buyer.tenantId, lagos]);
      const vehicles = [randomUUID(), randomUUID()];
      for (const [i, v] of vehicles.entries()) {
        await run("insert into fleet_vehicles (id, tenant_id, plate_number, make, model, status) values (?, ?, ?, 'Test', 'Vehicle', 'active')", [v, buyer.tenantId, `PF-${i}-${v.slice(0, 4)}`]);
      }
      const day = new Date(lagosToday(new Date()).getTime() + 2 * 86_400_000).toISOString().slice(0, 10);

      expect((await installation.options(buyer.tenantId, id)).batches).toMatchObject([{ offerId: id, quantity: 2, canBook: true }]);
      await expect(installation.options(customer().tenantId, id)).rejects.toThrow('Device request not found');
      expect(await installation.slots(buyer.tenantId, id, day)).toContain('morning');
      const input = { offerId: id, date: day, timeSlot: 'morning' as const, vehicleIds: vehicles, contactName: 'Buyer', contactPhone: '08000000000' };
      const [one, again] = await Promise.all([installation.book(buyer.tenantId, id, input), installation.book(buyer.tenantId, id, input)]);
      expect(again.id).toBe(one.id);
      expect((await installation.book(buyer.tenantId, id, input)).id).toBe(one.id);
      const job = (await jobs.findById(one.id))!;
      expect(job).toMatchObject({ stockOfferId: id, applicationId: null });
      const [{ partner_id, installer_partner }] = await run<{ partner_id: string; installer_partner: string }>(
        'select o.partner_id, i.partner_id installer_partner from installation_orders o join installers i on i.id = o.installer_id where o.id = ?', [one.id]);
      expect([partner_id, installer_partner]).toEqual([p.id, p.id]);
      expect(installer_partner).not.toBe(other.id);
      expect((await jobs.findAssignments(one.id)).map((a) => a.fleetDeviceId).sort()).toEqual(picked);
    });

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

    it('lists to a partner only the orders holding its units, so paid orders waiting for units are listed to no partner', async () => {
      const { p, id } = await paidOrder(1, 1);
      const m = await catalog();
      await units(m, 1, await partner(m, ['Lagos']));
      const late = (await service.create(customer(), order(m, 1))).order;
      await age(late.id, 16);
      await service.expireDue();
      await pay((await service.create(customer(), order(m, 1))).order.id);
      await pay(late.id);
      expect(await stateOf(late.id)).toBe('choosing');
      const other = await catalog();
      await units(other, 1);
      const waitingPaid = (await service.create(customer(), order(other, 1))).order;
      for (const to of ['paying', 'paid']) {
        await orm.em.fork().transactional(async (tx) => {
          await tx.execute(`select set_config('device_order.reason', 'test', true)`);
          await tx.execute('update device_orders set state = ? where id = ?', [to, waitingPaid.id]);
        });
      }
      expect(await stateOf(waitingPaid.id)).toBe('paid');
      expect((await swaps.list(p.id, { state: 'paid', limit: 100 })).orders).toEqual([]);
      expect((await swaps.list(p.id, { limit: 100 })).orders.map((o) => o.id)).toContain(id);
      expect((await swaps.list(p.id, { limit: 100 })).orders.map((o) => o.id)).not.toContain(late.id);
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

    const unitOf = async (p: { id: string }, id: string, deviceId: string) =>
      (await swaps.list(p.id, { only: id })).orders[0].units.find((u) => u.deviceId === deviceId)!;
    const lockCases: [string, Record<string, unknown>, string][] = [
      ['unassigned', {}, 'none'], ['assigned', {}, 'none'], ['scheduled', {}, 'none'], ['overdue', {}, 'none'],
      ['issue_reported', { pre_exception_status: 'scheduled' }, 'none'],
      ['en_route', {}, 'set_out'], ['issue_reported', { pre_exception_status: 'en_route' }, 'set_out'],
      ['in_progress', { started_at: new Date() }, 'being_fitted'],
      ['issue_reported', { pre_exception_status: 'in_progress', started_at: new Date() }, 'being_fitted'],
      ['completed', { started_at: new Date(), completed_at: new Date() }, 'fitted'],
      ['cancelled', {}, 'none'], ['cancelled', { started_at: new Date() }, 'being_fitted'],
    ];
    it.each(lockCases)('a unit on a %s job %j locks as %s, and its whole job with it', async (status, extra, lock) => {
      const { p, ids, buyer, id, picked } = await paidOrder();
      const job = await bookJob(buyer.tenantId, id, picked[0], status, extra, picked[1]);
      for (const unit of picked) {
        expect(await unitOf(p, id, unit)).toMatchObject({ lock, swappable: lock === 'none',
          installation: status === 'cancelled' && lock === 'none' ? null : { jobId: job, status, installerName: null } });
      }
      const spare = ids.find((u) => !picked.includes(u))!;
      if (lock === 'none') {
        expect(await code(swap(p, id, picked[1], spare))).toBeNull();
      } else {
        expect(await swap(p, id, picked[1], spare).then(() => null, (e: DeviceOrderError) => ({ code: e.code, ...e.extra })))
          .toEqual({ code: 'INSTALLATION_STARTED', lock, deviceId: picked[1] });
        expect(await unitsOf(id)).toEqual(picked);
      }
    });

    it('shows the job, installer and vehicle of a booked unit and when the last unit was fitted', async () => {
      const { p, buyer, id, picked } = await paidOrder();
      const fittedAt = new Date('2026-12-20T10:00:00Z');
      const job = await bookJob(buyer.tenantId, id, picked[0], 'completed', { started_at: fittedAt, completed_at: fittedAt }, picked[1]);
      const [listed] = (await swaps.list(p.id, { only: id })).orders;
      expect(listed).toMatchObject({ status: 'finished', lastFittedAt: fittedAt, transferFailedAt: null,
        pickup: { id: lagos, name: 'Ikeja store', city: 'Ikeja', state: 'Lagos' } });
      expect(listed.units[0]).toMatchObject({ lock: 'fitted', installation: { jobId: job, status: 'completed',
        vehicle: { registration: 'ABC-123', make: 'Toyota', model: 'Hilux' } } });
      expect((await swaps.list(p.id, { status: 'finished', limit: 100 })).orders.map((o) => o.id)).toContain(id);
      expect((await swaps.list(p.id, { status: 'new', limit: 100 })).orders.map((o) => o.id)).not.toContain(id);
    });

    it('makes a swap and an installer setting out at the same time take turns', async () => {
      const { p, ids, buyer, id, picked } = await paidOrder();
      const job = await bookJob(buyer.tenantId, id, picked[0], 'scheduled');
      const spare = ids.find((u) => !picked.includes(u))!;
      const installer = orm.em.fork();
      await installer.begin();
      await installer.execute('select id from installation_orders where id = ? for update', [job]);
      const swapping = code(swap(p, id, picked[0], spare));
      await new Promise((r) => setTimeout(r, 300));
      await installer.execute(`update installation_orders set status = 'en_route' where id = ?`, [job]);
      await installer.commit();
      expect(await swapping).toBe('INSTALLATION_STARTED');
      expect(await unitsOf(id)).toEqual(picked);
    });

    it('puts a swapped-out unit back in the same partner\'s free stock', async () => {
      const { p, ids, id, picked } = await paidOrder();
      const spare = ids.find((u) => !picked.includes(u))!;
      await swap(p, id, picked[0], spare);
      const replacements = (await swaps.replacements(p.id, id, picked[1])).units;
      expect(replacements.map((r) => r.deviceId)).toContain(picked[0]);
      expect(replacements[0].addedAt).toBeInstanceOf(Date);
      const imei = (await run<{ imei: string }>('select imei from fleet_devices where id = ?', [picked[0]]))[0].imei;
      expect((await swaps.replacements(p.id, id, picked[1], { q: imei.slice(-6) })).units).toEqual([expect.objectContaining({ deviceId: picked[0] })]);
      expect((await swaps.replacements(p.id, id, picked[1], { limit: 1 }))).toMatchObject({ total: replacements.length, units: [expect.anything()] });
    });

    it('swaps several units all or nothing and names the unit it refused', async () => {
      const { m, p, ids, buyer, id, picked } = await paidOrder(2, 2);
      const spares = ids.filter((u) => !picked.includes(u));
      const [theirs] = await units(m, 1, await partner(m, ['Lagos']));
      const refused = await swaps.swapMany(p.id, 'partner-user', id, [
        { deviceId: picked[0], replacementDeviceId: spares[0] }, { deviceId: picked[1], replacementDeviceId: theirs },
      ]).then(() => null, (e: DeviceOrderError) => ({ code: e.code, ...e.extra }));
      expect(refused).toEqual({ code: 'INVALID_REPLACEMENT', deviceId: picked[1] });
      expect(await unitsOf(id)).toEqual(picked);
      expect(await holdOf(spares[0])).toMatchObject({ hold_cause: null });
      await bookJob(buyer.tenantId, id, picked[1], 'en_route');
      expect(await swaps.swapMany(p.id, 'partner-user', id, [
        { deviceId: picked[0], replacementDeviceId: spares[0] }, { deviceId: picked[1], replacementDeviceId: spares[1] },
      ]).then(() => null, (e: DeviceOrderError) => ({ code: e.code, ...e.extra }))).toEqual({ code: 'INSTALLATION_STARTED', lock: 'set_out', deviceId: picked[1] });
      expect(await unitsOf(id)).toEqual(picked);
      const p2 = await paidOrder(2, 2);
      const spares2 = p2.ids.filter((u) => !p2.picked.includes(u));
      const done = await swaps.swapMany(p2.p.id, 'partner-user', p2.id, p2.picked.map((d, i) => ({ deviceId: d, replacementDeviceId: spares2[i] })));
      expect(await unitsOf(p2.id)).toEqual([...spares2].sort());
      expect(done.swaps).toHaveLength(2);
      expect(await swaps.swaps(p2.id)).toHaveLength(2);
    });

    it('flags a refused move to the customer and sends the units again when asked, safely more than once', async () => {
      const stock = sqlFleetStock(run);
      const refuse = new Set<string>();
      const real = fleetSync(config, { ...stock, transferUnits: async (t, d) => stock.transferUnits(t, d.filter((x) => !refuse.has(x))) },
        sqlFleetSetupRequests(run));
      const live = new DeviceOrderSwaps(repo, service, real);
      const { p, buyer, id, picked } = await paidOrder();
      refuse.add(picked[1]);
      await real.run({ kind: 'transfer-units', tenantId: buyer.tenantId, deviceIds: picked, orderId: id });
      let [listed] = (await live.list(p.id, { only: id })).orders;
      expect(listed).toMatchObject({ status: 'transfer_failed', transferFailedAt: expect.any(Date), transferProblem: expect.stringContaining(picked[1]) });
      expect((await live.list(p.id, { status: 'transfer_failed', limit: 100 })).orders.map((o) => o.id)).toContain(id);
      expect(await live.resend(p.id, id).then(() => null, (e: DeviceOrderError) => ({ code: e.code, ...e.extra })))
        .toEqual({ code: 'TRANSFER_REFUSED', deviceIds: [picked[1]] });
      refuse.clear();
      listed = await live.resend(p.id, id);
      expect(listed).toMatchObject({ status: 'new', transferFailedAt: null, transferProblem: null });
      expect(await live.resend(p.id, id)).toMatchObject({ transferFailedAt: null });
      for (const unit of picked) expect(await holdOf(unit)).toMatchObject({ tenant_id: buyer.tenantId, hold_cause: null });
      const other = await partner((await catalog()), ['Lagos']);
      expect(await code(live.resend(other.id, id))).toBe('ORDER_NOT_FOUND');
    });

    async function bookJob(tenantId: string, orderId: string, deviceId: string, status: string,
      extra: Record<string, unknown> = {}, ...more: string[]) {
      const jobId = randomUUID();
      const vehicles = [deviceId, ...more].map((_, i) => ({ id: `vehicle-${i + 1}`, registrationNumber: 'ABC-123', make: 'Toyota', model: 'Hilux' }));
      await run(`insert into installation_orders(id, order_number, tenant_id, scheduled_date, time_slot, address_line, city, state, site_contact_name,
          site_contact_phone, status, stock_offer_id, stock_installation, pre_exception_status, started_at, completed_at, cancelled_at)
        values (?, ?, ?, now(), 'morning', '1 Road', 'Ikeja', 'Lagos', 'Site', '+2348000000000', ?, ?, ?::jsonb, ?, ?, ?, ?)`,
      [jobId, 'INS-' + jobId.slice(0, 8), tenantId, status, orderId, JSON.stringify({ requestId: orderId, vehicles }),
        extra.pre_exception_status ?? null, extra.started_at ?? null, extra.completed_at ?? null, status === 'cancelled' ? new Date() : null]);
      for (const [i, unit] of [deviceId, ...more].entries()) {
        await run(`insert into installation_device_assignments(id, order_id, device_index, vehicle_id, fleet_device_id) values (?, ?, ?, ?, ?)`,
          [randomUUID(), jobId, i, `vehicle-${i + 1}`, unit]);
      }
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

    async function lateSignup(free: number, taken: number, quantity = 2) {
      const m = await catalog();
      await units(m, free);
      const a = application();
      await reserve(a, [{ modelId: m.id, quantity }]);
      const [mine] = await signup.forApplication(a.applicationId);
      await age(mine!.id, 16);
      if (taken) await pay((await service.create(customer(), order(m, taken))).order.id);
      await signup.settle(a.reference, 'paid', 'test');
      expect(await stateOf(mine!.id)).toBe('paid_late');
      return { m, a, mine: mine! };
    }
    const shortfall = (a: { applicationId: string; reference: string }, modelId: string, paid: number, short: number) => {
      const id = randomUUID();
      return run(`insert into onboarding_stock_shortfalls (id, application_id, payment_reference, request_id, model_id, paid, short)
        values (?, ?, ?, ?, ?, ?, ?)`, [id, a.applicationId, a.reference, 'REQ-' + id, modelId, paid, short]).then(() => id);
    };

    it('keeps a sign-up payment whose trackers partly ran out, and asks again only for the missing ones', async () => {
      const { m, a, mine } = await lateSignup(2, 1);
      expect(await claim(a, m.id, 2)).toHaveLength(1);
      expect(await repo.find(mine.id)).toMatchObject({ state: 'choosing', missing_quantity: 1, refund_kobo: null });
      const id = await shortfall(a, m.id, 2, 1);
      await repo.transaction(async (tx) => {
        await run("update onboarding_stock_shortfalls set short = 0, status = 'resolved' where id = ?", [id]);
        await signup.shortfallResolved(tx, id);
      });
      expect(await repo.find(mine.id)).toMatchObject({ state: 'allocated', missing_quantity: null });
    });

    it('keeps a sign-up payment whose trackers all ran out in choosing while it waits, and allocates once every line is settled', async () => {
      const { m, a, mine } = await lateSignup(2, 2);
      expect(await claim(a, m.id, 2)).toHaveLength(0);
      expect(await repo.find(mine.id)).toMatchObject({ state: 'choosing', missing_quantity: 2 });
      const [one, two] = [await shortfall(a, m.id, 1, 1), await shortfall(a, m.id, 1, 1)];
      await run("update onboarding_stock_shortfalls set status = 'waitlist' where id = ?", [two]);
      await repo.transaction(async (tx) => {
        await run("update onboarding_stock_shortfalls set short = 0, status = 'resolved' where id = ?", [one]);
        await signup.shortfallResolved(tx, one);
      });
      expect(await stateOf(mine.id)).toBe('choosing');
      await repo.transaction(async (tx) => {
        await run("update onboarding_stock_shortfalls set short = 0, status = 'resolved' where id = ?", [two]);
        await signup.shortfallResolved(tx, two);
      });
      expect(await stateOf(mine.id)).toBe('allocated');
    });

    it('settles two sign-up payments over the same two models at once without a deadlock', async () => {
      const [m1, m2] = [await catalog(), await catalog()];
      await units(m1, 40);
      await units(m2, 40);
      for (let round = 0; round < 12; round++) {
        const [a, b] = [application(), application()];
        await reserve(a, [{ modelId: m1.id, quantity: 1 }, { modelId: m2.id, quantity: 1 }]);
        await reserve(b, [{ modelId: m2.id, quantity: 1 }, { modelId: m1.id, quantity: 1 }]);
        const results = await Promise.all([a, b].map((x) => code(signup.settle(x.reference, 'paid', 'test'))));
        expect(results).toEqual([null, null]);
      }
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

    it('tells a waiting customer again when new units come in after their day of first call', async () => {
      const m = await catalog();
      const w = waiter();
      await waitlist.join(w, { modelId: m.id, quantity: 1, pickupLocationId: lagos });
      const [first] = await units(m, 1);
      await waitlist.notifyDue();
      const told = () => notices.filter((n) => n.recipient === w.email).length;
      expect(told()).toBe(1);
      await pay((await service.create(customer(), order(m, 1))).order.id);
      await run(`update device_order_waitlist set notified_at = now() - interval '3 days' where tenant_id = ?`, [w.tenantId]);
      await waitlist.notifyDue();
      expect(told()).toBe(1);
      await units(m, 5);
      await waitlist.notifyDue();
      expect(told()).toBe(2);
      await waitlist.notifyDue();
      expect(told()).toBe(2);
      expect(first).toBeDefined();
    });

    it('lets a paid order whose trackers ran out wait for its own model and tells the customer to choose them', async () => {
      const m = await catalog();
      await units(m, 1);
      const buyer = waiter();
      const late = (await service.create(buyer, order(m, 1))).order;
      await age(late.id, 16);
      await service.expireDue();
      await pay((await service.create(customer(), order(m, 1))).order.id);
      await pay(late.id);
      expect(await stateOf(late.id)).toBe('choosing');
      expect(await waitlist.waitFor(buyer.tenantId, late.id)).toMatchObject({ state: 'choosing', waiting: true });
      expect(await waitlist.waitFor(buyer.tenantId, late.id)).toMatchObject({ waiting: true });
      expect(await code(waitlist.waitFor(customer().tenantId, late.id))).toBe('ORDER_NOT_FOUND');
      await units(m, 1);
      await waitlist.notifyDue();
      expect(notices.find((n) => n.recipient === buyer.email)?.content).toContain(`order ${late.id} is already paid`);
      expect(await code(waitlist.waitFor(buyer.tenantId, late.id))).toBe('STOCK_AVAILABLE');
      expect(await service.choose(buyer.tenantId, late.id, { modelId: m.id })).toMatchObject({ state: 'allocated', waiting: false });
      expect(await run('select count(*)::int n from device_order_waitlist where order_id = ? and left_at is null', [late.id])).toEqual([{ n: 0 }]);
      expect(await code(waitlist.waitFor(buyer.tenantId, late.id))).toBe('NOTHING_TO_CHOOSE');
    });

    it('saves the wait beside the customer\'s own entry and another paid order, and tells only the paid orders', async () => {
      const m = await catalog();
      await units(m, 2);
      const buyer = waiter();
      const late = [];
      for (let i = 0; i < 2; i++) {
        late.push((await service.create(buyer, order(m, 1))).order);
        await age(late[i]!.id, 16);
        await service.expireDue();
      }
      await pay((await service.create(customer(), order(m, 2))).order.id);
      await waitlist.join(buyer, { modelId: m.id, quantity: 1, pickupLocationId: lagos });
      for (const o of late) await pay(o.id);
      for (const o of late) {
        expect(await stateOf(o.id)).toBe('choosing');
        expect(await waitlist.waitFor(buyer.tenantId, o.id)).toMatchObject({ waiting: true });
      }
      await units(m, 3);
      await waitlist.notifyDue();
      const told = notices.filter((n) => n.recipient === buyer.email).map((n) => n.content);
      expect(told).toHaveLength(2);
      expect(told.every((c) => c.includes('is already paid'))).toBe(true);
      expect((await waitlist.list(buyer.tenantId)).entries).toHaveLength(1);
    });

    it('lets a choosing customer stop waiting', async () => {
      const m = await catalog();
      await units(m, 1);
      const buyer = waiter();
      const late = (await service.create(buyer, order(m, 1))).order;
      await age(late.id, 16);
      await service.expireDue();
      await pay((await service.create(customer(), order(m, 1))).order.id);
      await pay(late.id);
      await waitlist.waitFor(buyer.tenantId, late.id);
      expect(await waitlist.stopWaiting(buyer.tenantId, late.id)).toMatchObject({ state: 'choosing', waiting: false });
    });
  });
});
