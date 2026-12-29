import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InstallerAssignmentService } from '@auth/installation/application/services/installer-assignment.service';
import { ManageInstallationOrdersUseCases } from '@auth/installation/application/use-cases/manage-installation-orders.use-cases';
import { transitionOrder, unassignOrder, type InstallationOrderStatus } from '@auth/installation/domain/installation-order';
import type { StoredInstallationOrder } from '@auth/installation/domain/installation-order.repository';
import type { HandPick } from '@auth/installation/domain/ports/job-history.port';
import { MikroInstallationJobReader } from '@auth/installation/infrastructure/persistence/mikro-installation-job.reader';
import {
  MikroInstallationOrderRepository,
  MikroInstallerRepository,
  MikroJobHistory,
} from '@auth/installation/infrastructure/persistence/mikro-installation.repositories';
import { InstallationJobNotFoundError } from '@auth/installation/domain/installation-job.errors';
import { dbEnabled, getConfig, getOrm } from './helper';

describe.skipIf(!dbEnabled)('installation job history (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const config = { db: getConfig(), persistence: { backend: 'mikro-orm' }, fleet: { installerMaxScheduledJobs: 3 } };
  const sync = { run: async () => {} } as never;
  const orders = new MikroInstallationOrderRepository(config as never, sync);
  const installers = new MikroInstallerRepository(config as never);
  const history = new MikroJobHistory(config as never, sync);
  const assignment = new InstallerAssignmentService(installers, orders, config as never, undefined, undefined, history);
  const run = (sql: string, params: unknown[] = []) => orm.em.getConnection().execute(sql, params);
  const actor = { id: randomUUID(), name: 'partner@example.test' };

  beforeAll(async () => { orm = await getOrm(); });
  afterAll(async () => { await orm?.close(); });

  async function installer(state: string, name: string) {
    const id = randomUUID();
    await installers.save({
      id, userId: randomUUID(), partnerId: null, code: `INS-${id.slice(0, 6)}`, firstName: name, lastName: 'Test', fullName: `${name} Test`,
      email: `${id}@example.test`, phoneNumber: '+2348000000000', team: '', state, city: 'Ikeja', serviceAreas: [state],
      capabilities: ['device_installation'], photoKey: null, notificationPreferences: null, displayPreferences: null, status: 'active',
      maxActiveJobs: 3, lastActivityAt: null, createdAt: new Date(), updatedAt: new Date(),
    });
    return id;
  }

  async function job(state: string, partnerId: string | null = null): Promise<StoredInstallationOrder> {
    const id = randomUUID();
    await run(`insert into installation_orders(id, order_number, tenant_id, scheduled_date, time_slot, address_line, city, state, site_contact_name,
        site_contact_phone, status, partner_id, stock_offer_id, stock_installation)
      values (?, ?, ?, date_trunc('day', now()) + interval '3 days', 'morning', '1 Road', 'Ikeja', ?, 'Site', '+2348000000000', 'unassigned', ?, ?, '{"vehicles":[]}'::jsonb)`,
    [id, `JH-${id.slice(0, 8)}`, randomUUID(), state, partnerId, randomUUID()]);
    return (await orders.findById(id))!;
  }

  async function move(order: StoredInstallationOrder, to: InstallationOrderStatus) {
    const moved = transitionOrder(order, to, new Date());
    expect(await orders.transition(moved, order.status)).toBe(true);
    return moved;
  }

  const steps = async (orderId: string) => (await history.list(orderId)).map((e) => e.step).reverse();
  const pick = (order: StoredInstallationOrder, installerId: string, onlyWhenNoOneLeft = true): HandPick => ({
    order, installerId, actor, from: ['unassigned', 'assigned', 'scheduled', 'overdue'], onlyWhenNoOneLeft, maxActiveJobs: 3, now: new Date(),
  });

  it('records every step of a job, once each, with who and why', async () => {
    const state = `Hist-${randomUUID().slice(0, 8)}`;
    const ada = await installer(state, 'Ada');
    const bola = await installer(`Elsewhere-${randomUUID().slice(0, 8)}`, 'Bola');
    let order = await job(state);

    const assign = await assignment.assigner();
    const offered = await assign(order, new Date());
    expect(offered?.installer.id).toBe(ada);
    order = (await orders.findById(order.id))!;
    expect(await orders.rejectOffer(unassignOrder(order, new Date()), { orderId: order.id, installerId: ada, reason: 'Too far', rejectedAt: new Date() }))
      .toBe(true);
    order = (await orders.findById(order.id))!;
    const excluded = new Set([ada]);
    expect(await (await assignment.assigner())(order, new Date(), excluded)).toBeNull();
    expect(await (await assignment.assigner())(order, new Date(), excluded)).toBeNull();

    expect(await history.pick(pick(order, bola))).toBe('picked');
    order = (await orders.findById(order.id))!;
    expect(order).toMatchObject({ status: 'scheduled', installerId: bola });
    order = await move(order, 'en_route');
    order = await move(order, 'in_progress');
    order = await move(order, 'issue_reported');
    order = await move(order, 'in_progress');
    await move(order, 'completed');

    expect(await steps(order.id)).toEqual([
      'booked', 'asked', 'declined', 'no_one_left', 'picked', 'set_out', 'started', 'problem_reported', 'resumed', 'completed',
    ]);
    const entries = await history.list(order.id);
    expect(entries.find((e) => e.step === 'declined')).toMatchObject({ installerId: ada, reason: 'Too far' });
    expect(entries.find((e) => e.step === 'no_one_left')).toMatchObject({
      attentionReason: 'no_free_installer', skipped: [{ installerId: ada, name: 'Ada Test', why: 'declined' }],
    });
    expect(entries.find((e) => e.step === 'picked')).toMatchObject({ installerId: bola, actorId: actor.id, actorName: actor.name });

    const cancelled = await job(state);
    await move(cancelled, 'cancelled');
    expect(await steps(cancelled.id)).toEqual(['booked', 'cancelled']);
    await expect(run('delete from installation_job_history where order_id = ?', [cancelled.id])).rejects.toThrow(/append-only/);
  });

  it('lets a partner pick only after the system ran out of installers, and an admin at any open step', async () => {
    const state = `Hist-${randomUUID().slice(0, 8)}`;
    const ada = await installer(state, 'Ada');
    const order = await job(`Nowhere-${randomUUID().slice(0, 8)}`);
    expect(await history.pick(pick(order, ada))).toBe('not_allowed');
    expect(await history.pickable([order.id])).toEqual(new Set());
    expect(await history.pick(pick(order, ada, false))).toBe('picked');
    expect(await steps(order.id)).toEqual(['booked', 'picked']);
  });

  it('gives the job to one side only when the sweep and a hand pick race', async () => {
    for (let round = 0; round < 5; round++) {
      const state = `Hist-${randomUUID().slice(0, 8)}`;
      const order = await job(state);
      expect(await (await assignment.assigner())(order, new Date())).toBeNull();
      const [found, picker] = [await installer(state, 'Ada'), await installer(`Elsewhere-${randomUUID().slice(0, 8)}`, 'Bola')];
      const assign = await assignment.assigner();
      const [swept, picked] = await Promise.all([assign(order, new Date()), history.pick(pick(order, picker))]);

      const final = (await orders.findById(order.id))!;
      const after = (await steps(order.id)).slice(2);
      if (picked === 'picked') {
        expect(swept).toBeNull();
        expect(final).toMatchObject({ status: 'scheduled', installerId: picker });
        expect(after).toEqual(['picked']);
      } else {
        expect(picked).toBe('not_allowed');
        expect(swept?.installer.id).toBe(found);
        expect(final).toMatchObject({ status: 'assigned', installerId: found });
        expect(after).toEqual(['asked']);
      }
    }
  });

  it('never lets a hand pick land on a job an installer is still deciding on', async () => {
    for (let round = 0; round < 5; round++) {
      const state = `Hist-${randomUUID().slice(0, 8)}`;
      const ada = await installer(state, 'Ada');
      const picker = await installer(`Elsewhere-${randomUUID().slice(0, 8)}`, 'Bola');
      const order = await job(state);
      await (await assignment.assigner())(order, new Date());
      const offered = (await orders.findById(order.id))!;
      const decline = async () => {
        await orders.rejectOffer(unassignOrder(offered, new Date()), { orderId: order.id, installerId: ada, reason: 'Sick', rejectedAt: new Date() });
        await (await assignment.assigner())((await orders.findById(order.id))!, new Date(), new Set([ada]));
      };
      const [, picked] = await Promise.all([decline(), history.pick(pick({ ...offered, status: 'unassigned', installerId: null }, picker))]);

      const final = (await orders.findById(order.id))!;
      const done = await steps(order.id);
      if (picked === 'picked') {
        expect(final).toMatchObject({ status: 'scheduled', installerId: picker });
        expect(done).toEqual(['booked', 'asked', 'declined', 'no_one_left', 'picked']);
      } else {
        expect(picked).toBe('not_allowed');
        expect(final).toMatchObject({ status: 'unassigned', installerId: null });
        expect(done).toEqual(['booked', 'asked', 'declined', 'no_one_left']);
      }
    }
  });

  it("shows the history on the owning partner's job and hides the job from every other partner", async () => {
    const [mine, theirs] = [randomUUID(), randomUUID()];
    for (const id of [mine, theirs]) {
      await run(`insert into device_partners (id,company_name,contact_name,email,phone_number,status)
        values (?,'Test partner','Test contact',?,'+2348000000000','active')`, [id, `${id}@example.test`]);
    }
    const state = `Hist-${randomUUID().slice(0, 8)}`;
    const order = await job(state, mine);
    await (await assignment.assigner())(order, new Date());
    const views = new ManageInstallationOrdersUseCases(
      orders, new MikroInstallationJobReader(config as never), installers, { forTenant: async () => new Map() } as never,
      {} as never, {} as never, {} as never, {} as never, { findByRelatedOrders: async () => [] } as never,
      { findById: async () => null, findLatestByTenantId: async () => null, findVehiclesByApplicationId: async () => [] } as never,
      { findByDeviceIds: async () => [] } as never, undefined, config as never, history,
    );

    const detail = await views.detailForPartner(mine, order.id);
    expect(detail).toMatchObject({ canPickInstaller: true, problem: null });
    expect(detail.history.map((e) => e.step)).toEqual(['no_one_left', 'booked']);
    await expect(views.detailForPartner(theirs, order.id)).rejects.toBeInstanceOf(InstallationJobNotFoundError);
  });
});
