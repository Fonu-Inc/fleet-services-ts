import { describe, expect, it } from 'vitest';
import { InstalledSimRegistrar } from '@auth/sims/application/services/installed-sim.registrar';
import { SimCacheResyncService } from '@auth/sims/application/services/sim-cache-resync.service';
import type { SimChangedEvent } from '@auth/sims/domain/sim-changed-event.publisher';
import type { StoredSim } from '@auth/sims/domain/sim.repository';
import { InMemorySimRepository } from '@auth/sims/infrastructure/persistence/in-memory-sim.repository';

function recorder() {
  const events: SimChangedEvent[] = [];
  return { events, publisher: { publish: async (e: SimChangedEvent) => { events.push(e); } } };
}

function sim(overrides: Partial<StoredSim>): StoredSim {
  const now = new Date('2026-12-01T00:00:00Z');
  return {
    id: 'sim', iccid: null, imsi: null, msisdn: null, carrier: 'MTN', plan: 'iot_basic', status: 'active',
    tenantId: 't1', deviceId: null, deviceName: null, deviceImei: null, deviceType: null, vehicleId: null,
    suspensionReason: null, notes: null, dataUsageMb: 0, dataLimitMb: 0, smsUsage: 0, smsLimit: 0,
    monthlyCostNgn: 0, activationDate: null, expiryDate: null, lastActivity: null, signalStrength: null,
    networkType: null, roaming: false, fonuSimId: null, fonuStatus: null, createdAt: now, updatedAt: now,
    ...overrides,
  };
}

const FITTED = { tenantId: 't1', msisdn: '0803 000 0001', fleetDeviceId: 'dev-1', imei: '358000000000001', fleetVehicleId: 'veh-1', deviceName: 'Truck 1' };

describe('SIM cache sync', () => {
  it('announces the SIM an installer fits, once', async () => {
    const repo = new InMemorySimRepository();
    const { events, publisher } = recorder();
    const registrar = new InstalledSimRegistrar(repo, publisher);

    await registrar.register(FITTED);
    await registrar.register(FITTED);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'assigned', tenant_id: 't1', device_id: 'dev-1', msisdn: '08030000001', vehicle_id: 'veh-1' });
  });

  it('clears the old device when a fitted number moves to another tracker', async () => {
    const repo = new InMemorySimRepository();
    await repo.save(sim({ id: 's1', msisdn: '08030000001', deviceId: 'dev-old' }));
    const { events, publisher } = recorder();

    await new InstalledSimRegistrar(repo, publisher).register(FITTED);

    expect(events.map((e) => [e.action, e.device_id])).toEqual([['unassigned', 'dev-old'], ['assigned', 'dev-1']]);
  });

  it('re-announces every fitted SIM across pages and skips unfitted ones', async () => {
    const repo = new InMemorySimRepository();
    for (let i = 0; i < 501; i += 1) {
      await repo.save(sim({ id: `s${String(i).padStart(4, '0')}`, msisdn: `0803${i}`, deviceId: `dev-${i}` }));
    }
    await repo.save(sim({ id: 'spare', msisdn: '0809', deviceId: null }));
    await repo.save(sim({ id: 'pool', msisdn: '0810', deviceId: 'dev-x', tenantId: null }));
    const { events, publisher } = recorder();
    const config = { persistence: { backend: 'in-memory' } };

    const result = await new SimCacheResyncService(config as never, repo, publisher).run();

    expect(result.published).toBe(501);
    expect(new Set(events.map((e) => e.sim_id)).size).toBe(501);
    expect(events.every((e) => e.action === 'updated')).toBe(true);
  });
});
