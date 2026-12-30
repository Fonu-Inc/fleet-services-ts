import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InstallerAssignmentService } from '@auth/installation/application/services/installer-assignment.service';
import { AdminJobChangesUseCases } from '@auth/installation/application/use-cases/admin-job-changes.use-cases';
import { ManageInstallationOrdersUseCases } from '@auth/installation/application/use-cases/manage-installation-orders.use-cases';
import { releaseOrder, transitionOrder, unassignOrder, type InstallationOrderStatus } from '@auth/installation/domain/installation-order';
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
  const actor = { type: 'partner' as const, id: randomUUID(), name: 'partner@example.test', partnerId: randomUUID() };

  beforeAll(async () => { orm = await getOrm(); });
  afterAll(async () => { await orm?.close(); });

  async function installer(state: string, name: string, partnerId: string | null = null) {
    const id = randomUUID();
    await installers.save({
      id, userId: randomUUID(), partnerId, code: `INS-${id.slice(0, 6)}`, firstName: name, lastName: 'Test', fullName: `${name} Test`,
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
    expect(entries.find((e) => e.step === 'declined')).toMatchObject({ installerId: ada, reason: 'Too far', actorType: 'installer', actorId: ada });
    expect(entries.find((e) => e.step === 'no_one_left')).toMatchObject({
      attentionReason: 'no_free_installer', skipped: [{ installerId: ada, name: 'Ada Test', why: 'declined' }],
    });
    expect(entries.find((e) => e.step === 'picked')).toMatchObject({
      installerId: bola, installerName: 'Bola Test', actorType: 'partner', actorPartnerId: actor.partnerId, actorId: actor.id, actorName: actor.name,
    });
    expect(entries.find((e) => e.step === 'booked')).toMatchObject({ actorType: 'system', actorId: null });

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

  async function partnerViews() {
    const [mine, theirs] = [randomUUID(), randomUUID()];
    for (const id of [mine, theirs]) {
      await run(`insert into device_partners (id,company_name,contact_name,email,phone_number,status)
        values (?,'Test partner','Test contact',?,'+2348000000000','active')`, [id, `${id}@example.test`]);
    }
    const views = new ManageInstallationOrdersUseCases(
      orders, new MikroInstallationJobReader(config as never), installers, { forTenant: async () => new Map() } as never,
      {} as never, {} as never, {} as never, {} as never, { findByRelatedOrders: async () => [] } as never,
      { findById: async () => null, findLatestByTenantId: async () => null, findVehiclesByApplicationId: async () => [] } as never,
      { findByDeviceIds: async () => [] } as never, undefined, config as never, history,
    );
    const admin = (orderId: string) => (views as unknown as { detailOf(id: string): ReturnType<typeof views.detailForPartner> }).detailOf(orderId);
    return { mine, theirs, views, admin };
  }

  it("shows the history on the owning partner's job and hides the job from every other partner", async () => {
    const { mine, theirs, views } = await partnerViews();
    const order = await job(`Hist-${randomUUID().slice(0, 8)}`, mine);
    await (await assignment.assigner())(order, new Date());

    const detail = await views.detailForPartner(mine, order.id);
    expect(detail).toMatchObject({ canPickInstaller: true, problem: null });
    expect(detail.history.map((e) => e.step)).toEqual(['no_one_left', 'booked']);
    await expect(views.detailForPartner(theirs, order.id)).rejects.toBeInstanceOf(InstallationJobNotFoundError);
  });

  it('names only the partner\'s own people to the partner, and every actor to FleetPro staff', async () => {
    const { mine, theirs, views, admin } = await partnerViews();
    const state = `Hist-${randomUUID().slice(0, 8)}`;
    const own = await installer(state, 'Own', mine);
    const outsider = await installer(`Elsewhere-${randomUUID().slice(0, 8)}`, 'Outsider', theirs);
    const order = await job(state, mine);
    await (await assignment.assigner())(order, new Date());
    const offered = (await orders.findById(order.id))!;
    await orders.rejectOffer(unassignOrder(offered, new Date()), { orderId: order.id, installerId: own, reason: 'Sick', rejectedAt: new Date() });
    await (await assignment.assigner())((await orders.findById(order.id))!, new Date(), new Set([own]));
    const staff = { type: 'platform' as const, id: randomUUID(), name: 'staff@fleetpro.test' };
    expect(await history.pick({ ...pick((await orders.findById(order.id))!, outsider, false), actor: staff })).toBe('picked');
    const partnerPick = await job(state, mine);
    await (await assignment.assigner())(partnerPick, new Date());
    const nobody = (await orders.findById(partnerPick.id))!;
    await orders.rejectOffer(unassignOrder(nobody, new Date()), { orderId: nobody.id, installerId: own, reason: 'Sick', rejectedAt: new Date() });
    await (await assignment.assigner())((await orders.findById(nobody.id))!, new Date(), new Set([own]));
    const spare = await installer(`Elsewhere-${randomUUID().slice(0, 8)}`, 'Spare', mine);
    expect(await history.pick({ ...pick((await orders.findById(nobody.id))!, spare), actor: { ...actor, partnerId: mine } })).toBe('picked');

    const seen = (await views.detailForPartner(mine, order.id)).history;
    expect(seen.find((e) => e.step === 'picked')).toMatchObject({ actorType: 'platform', actor: null, installer: { id: outsider, name: 'Outsider Test' } });
    expect(seen.find((e) => e.step === 'declined')).toMatchObject({ actorType: 'installer', actor: { id: own, name: 'Own Test' } });
    expect((await admin(order.id)).history.find((e) => e.step === 'picked'))
      .toMatchObject({ actorType: 'platform', actor: { id: staff.id, name: staff.name } });
    expect((await views.detailForPartner(mine, nobody.id)).history.find((e) => e.step === 'picked'))
      .toMatchObject({ actorType: 'partner', actor: { id: actor.id, name: actor.name } });
  });

  it('still reads the history, with the name, after an installer is removed', async () => {
    const { admin } = await partnerViews();
    const state = `Hist-${randomUUID().slice(0, 8)}`;
    const gone = await installer(state, 'Gone');
    const order = await job(state);
    await (await assignment.assigner())(order, new Date());
    await run('delete from installers where id = ?', [gone]);
    const read = (await admin(order.id)).history;
    expect(read.find((e) => e.step === 'asked')).toMatchObject({ installer: { id: gone, name: 'Gone Test' } });
  });
  function adminChanges(staff: { id: string; email: string; fullName: string }) {
    const changes = new AdminJobChangesUseCases(
      orders, installers, {} as never,
      { findById: async (id: string) => (id === staff.id ? { id, email: staff.email, profile: { fullName: staff.fullName } } : null) } as never,
      {} as never, { record: async () => ({}) } as never, { notify: async () => undefined } as never, undefined, history,
    );
    Object.assign(changes, { staff: async () => ({ id: staff.id, email: staff.email }) });
    return changes;
  }

  it('records a date or slot move made through updateDetails as rescheduled, by the staff member, by name', async () => {
    const { admin, views, mine } = await partnerViews();
    const state = `Hist-${randomUUID().slice(0, 8)}`;
    const ada = await installer(state, 'Ada');
    const booked = await job(state, mine);
    await (await assignment.assigner())(booked, new Date());
    await run(`update installation_orders set status = 'scheduled' where id = ?`, [booked.id]);
    const staff = { id: randomUUID(), email: 'staff@fleetpro.test', fullName: 'Staff Person' };
    const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    await adminChanges(staff).updateDetails('token', booked.id, { scheduledDate: day, timeSlot: 'afternoon' });

    expect((await history.list(booked.id))[0]).toMatchObject({ step: 'rescheduled', installerId: ada, actorType: 'platform', actorName: 'Staff Person' });
    expect((await admin(booked.id)).history[0]).toMatchObject({ step: 'rescheduled', actor: { id: staff.id, name: 'Staff Person' } });
    expect((await views.detailForPartner(mine, booked.id)).history[0]).toMatchObject({ step: 'rescheduled', actorType: 'platform', actor: null });
  });

  it('keeps the hand-pick open after a date move on a job waiting for one', async () => {
    const { mine, views } = await partnerViews();
    const waiting = await job(`Hist-${randomUUID().slice(0, 8)}`, mine);
    await (await assignment.assigner())(waiting, new Date());
    const day = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
    await adminChanges({ id: randomUUID(), email: 's@fleetpro.test', fullName: 'S' }).updateDetails('token', waiting.id, { scheduledDate: day });

    const detail = await views.detailForPartner(mine, waiting.id);
    expect(detail.history.map((e) => e.step)).toEqual(['rescheduled', 'no_one_left', 'booked']);
    expect(detail.canPickInstaller).toBe(true);
    const spare = await installer(`Elsewhere-${randomUUID().slice(0, 8)}`, 'Spare', mine);
    expect(await history.pick({ ...pick((await orders.findById(waiting.id))!, spare), actor: { ...actor, partnerId: mine } })).toBe('picked');
  });

  it('releases a scheduled job of a suspended installer back to the queue, once', async () => {
    const state = `Rel-${randomUUID().slice(0, 8)}`;
    const ada = await installer(state, 'Ada');
    const order = await job(state);
    await (await assignment.assigner())(order, new Date());
    const scheduled = await move((await orders.findById(order.id))!, 'scheduled');

    expect(await orders.findOpenByInstaller(ada)).toEqual([expect.objectContaining({ id: order.id, status: 'scheduled' })]);
    const released = releaseOrder(scheduled, new Date());
    expect(await orders.release(released, { status: 'scheduled', installerId: ada })).toBe(true);
    expect(await orders.release(released, { status: 'scheduled', installerId: ada })).toBe(false);

    expect(await orders.findById(order.id)).toMatchObject({ status: 'unassigned', installerId: null, assignedAt: null, acceptedAt: null });
    expect(await orders.findOpenByInstaller(ada)).toEqual([]);
    const entries = await history.list(order.id);
    expect(entries[0]).toMatchObject({ step: 'returned', installerId: ada });
  });
});
