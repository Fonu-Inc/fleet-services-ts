import { describe, expect, it, vi } from 'vitest';
import { ManageInstallersUseCases } from '@auth/installation/application/use-cases/manage-installers.use-cases';
import { InMemoryInstallationOrderRepository } from '@auth/installation/infrastructure/persistence/in-memory-installation.repositories';
import type { StoredInstallationOrder } from '@auth/installation/domain/installation-order.repository';

const NOW = new Date('2026-12-30T09:00:00Z');

function order(id: string, status: StoredInstallationOrder['status'], installerId: string | null = 'ada'): StoredInstallationOrder {
  return {
    id, orderNumber: `FL-${id}`, applicationId: `app-${id}`, tenantId: 't1', scheduledDate: new Date('2027-01-05T00:00:00Z'),
    timeSlot: 'morning', addressLine: '14 Kudirat Abiola Way', city: 'Ikeja', state: 'Lagos', siteContactName: 'Ada',
    siteContactPhone: '+2347014452219', notes: null, installerNotes: null, installerId, status,
    preExceptionStatus: null, assignedAt: NOW, acceptedAt: status === 'assigned' ? null : NOW, startedAt: null, issueReportedAt: null,
    completedAt: null, cancelledAt: null, reminderSentAt: null, createdAt: NOW, updatedAt: NOW,
  };
}

async function harness(nextInstaller: (orderId: string) => string | null) {
  const orders = new InMemoryInstallationOrderRepository();
  for (const o of [
    order('1', 'assigned'), order('2', 'scheduled'), order('3', 'overdue'), order('4', 'en_route'),
    order('5', 'in_progress'), order('6', 'completed'), order('7', 'scheduled', 'bola'),
  ]) await orders.save(o);
  const excludedSeen: string[][] = [];
  const assignment = {
    assigner: async () => async (o: StoredInstallationOrder, now: Date, excluded: Set<string>) => {
      excludedSeen.push([...excluded]);
      const id = nextInstaller(o.id);
      if (!id) return null;
      const assigned = { ...o, status: 'assigned' as const, installerId: id, assignedAt: now };
      await orders.save(assigned);
      return { order: assigned, installer: { id, fullName: `Installer ${id}` } };
    },
    reportUnassigned: vi.fn(async () => undefined),
  };
  const notices = { notify: vi.fn(async () => undefined) };
  const args = Array(17).fill(undefined) as ConstructorParameters<typeof ManageInstallersUseCases>;
  args[1] = orders as never;
  args[15] = assignment as never;
  args[16] = notices as never;
  const uc = new ManageInstallersUseCases(...args);
  const handOff = (uc as unknown as { handOffJobs: (id: string, now: Date) => Promise<Awaited<ReturnType<ManageInstallersUseCases['suspend']>>['jobs']> }).handOffJobs.bind(uc);
  return { orders, assignment, notices, excludedSeen, handOff };
}

describe("a suspended installer's jobs", () => {
  it('go to the next installer when they have not started, and stay put when under way', async () => {
    const h = await harness((id) => (id === '3' ? null : 'chidi'));
    const result = await h.handOff('ada', NOW);

    expect(result.reassigned.map((j) => [j.jobNumber, j.installer.id])).toEqual([['FL-1', 'chidi'], ['FL-2', 'chidi']]);
    expect(result.noInstaller).toEqual([{ id: '3', jobNumber: 'FL-3', status: 'unassigned' }]);
    expect(result.underWay.map((j) => [j.jobNumber, j.status])).toEqual([['FL-4', 'en_route'], ['FL-5', 'in_progress']]);

    expect(await h.orders.findById('3')).toMatchObject({ status: 'unassigned', installerId: null, acceptedAt: null });
    expect(await h.orders.findById('5')).toMatchObject({ status: 'in_progress', installerId: 'ada' });
    expect(await h.orders.findById('6')).toMatchObject({ status: 'completed', installerId: 'ada' });
    expect(await h.orders.findById('7')).toMatchObject({ installerId: 'bola' });
    expect(h.excludedSeen.every((e) => e.includes('ada'))).toBe(true);
    expect(h.notices.notify).toHaveBeenCalledTimes(2);
    expect(h.assignment.reportUnassigned).toHaveBeenCalledTimes(1);
  });

  it('leaves a job alone that changed under it', async () => {
    const h = await harness(() => 'chidi');
    const release = h.orders.release.bind(h.orders);
    vi.spyOn(h.orders, 'release').mockImplementation(async (released, from) => (released.id === '2' ? false : release(released, from)));
    const result = await h.handOff('ada', NOW);
    expect(result.reassigned.map((j) => j.jobNumber)).toEqual(['FL-1', 'FL-3']);
    expect(await h.orders.findById('2')).toMatchObject({ status: 'scheduled', installerId: 'ada' });
  });

  it('moves the other jobs when one fails', async () => {
    const h = await harness((id) => {
      if (id === '1') throw new Error('assign down');
      return 'chidi';
    });
    const release = h.orders.release.bind(h.orders);
    vi.spyOn(h.orders, 'release').mockImplementation(async (released, from) => {
      if (released.id === '2') throw new Error('db down');
      return release(released, from);
    });
    const result = await h.handOff('ada', NOW);
    expect(result.noInstaller.map((j) => j.jobNumber)).toEqual(['FL-1']);
    expect(result.failed).toEqual([{ id: '2', jobNumber: 'FL-2', status: 'scheduled' }]);
    expect(result.reassigned.map((j) => j.jobNumber)).toEqual(['FL-3']);
    expect(await h.orders.findById('1')).toMatchObject({ status: 'unassigned', installerId: null });
  });
});
