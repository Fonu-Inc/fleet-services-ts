import { describe, expect, it, vi } from 'vitest';
import { InMemoryActivityLogRepository } from '../../../apps/auth/src/in-memory-activity-log.repository';
import { summaryOf, TenantAuditLogUseCases } from '../../../apps/auth/src/tenant-audit-log.use-cases';
import type { ActivityLogEntry } from '../../../apps/auth/src/activity-log.types';

function entry(overrides: Partial<ActivityLogEntry>): ActivityLogEntry {
  return {
    id: 'log-1',
    tenantId: 't1',
    service: 'fleet',
    action: 'vehicle.updated',
    entityType: 'vehicle',
    entityId: 'veh-1',
    summary: 'Vehicle updated',
    actorId: 'usr-1',
    actorRole: 'OWNER_OPERATOR',
    actorName: 'Ada Okafor',
    actorEmail: 'ada@example.com',
    tenantName: null,
    metadata: {},
    occurredAt: '2026-12-17T10:00:00.000Z',
    recordedAt: '2026-12-17T10:00:00.000Z',
    ...overrides,
  };
}

async function setup() {
  const repository = new InMemoryActivityLogRepository();
  await repository.save(entry({ id: 'a' }));
  await repository.save(entry({
    id: 'b', service: 'tracking', action: 'alert.triggered', entityType: 'alert', entityId: 'alert-1',
    actorId: 'system', actorRole: 'system', actorName: null, actorEmail: null,
    metadata: { type: 'violation', vehicleId: 'veh-1' }, occurredAt: '2026-12-17T11:00:00.000Z',
  }));
  await repository.save(entry({
    id: 'c', service: 'notification', action: 'message.delivery.updated', entityType: 'message', entityId: 'push_alert-1',
    actorId: null, actorRole: null, actorName: null, actorEmail: null, occurredAt: '2026-12-17T12:00:00.000Z',
  }));
  const fleetFacts = {
    recordLabels: vi.fn().mockResolvedValue({ vehicles: new Map([['veh-1', 'Lexus RX350 APP178JS']]), drivers: new Map() }),
  };
  const useCases = new TenantAuditLogUseCases(
    { tenantViewerForAccessToken: async () => ({ tenantId: 't1' }) } as never,
    repository,
    { findAllByTenant: vi.fn().mockResolvedValue([]), findById: vi.fn().mockResolvedValue(null) } as never,
    fleetFacts as never,
  );
  return { useCases, fleetFacts };
}

describe('Tenant audit log', () => {
  it('leaves message delivery bookkeeping out of the list, the counts and the categories', async () => {
    const { useCases } = await setup();
    const { data } = await useCases.list('token', {}, {});
    expect(data.items.map((item) => item.id)).toEqual(['b', 'a']);
    expect(data.total).toBe(2);
    expect(data.counts.update).toBe(1);
    expect(data.categories).toEqual(['alert', 'vehicle']);
  });

  it('names records by their current name, an alert by its vehicle, with one fleet lookup per page', async () => {
    const { useCases, fleetFacts } = await setup();
    const { data } = await useCases.list('token', {}, {});
    const [alert, vehicle] = data.items;
    expect(vehicle.recordLabel).toBe('Lexus RX350 APP178JS');
    expect(alert.recordLabel).toBe('Lexus RX350 APP178JS');
    expect(alert.references).toEqual({ vehicleId: { type: 'vehicle', id: 'veh-1', label: 'Lexus RX350 APP178JS' } });
    expect(alert.systemActor).toBe(true);
    expect(vehicle.systemActor).toBe(false);
    expect(fleetFacts.recordLabels).toHaveBeenCalledTimes(1);
    expect(fleetFacts.recordLabels).toHaveBeenCalledWith('t1', { vehicleIds: ['veh-1'], driverIds: [], alertIds: ['alert-1'] });
  });

  it('names the platform as the actor in the report', async () => {
    const { useCases } = await setup();
    const { csv } = await useCases.report('token', {}, 'Africa/Lagos');
    expect(csv).toContain('FleetPro (automatic)');
    expect(csv).not.toContain('Message Delivery');
  });
});

describe('summaryOf', () => {
  const labels = {
    vehicle: new Map(), driver: new Map(), user: new Map(),
    alert: new Map([['a1', 'Lexus RX350 APP178JS was speeding at 56 km/h']]),
  };

  it('reads an alert as its headline, with the action in front when it is not the trigger', () => {
    expect(summaryOf(entry({ entityType: 'alert', entityId: 'a1', action: 'alert.triggered', summary: 'Fleet alert triggered' }), labels))
      .toBe('Lexus RX350 APP178JS was speeding at 56 km/h');
    expect(summaryOf(entry({ entityType: 'alert', entityId: 'a1', action: 'alert.resolved', summary: 'Alert resolved' }), labels))
      .toBe('Resolved: Lexus RX350 APP178JS was speeding at 56 km/h');
  });

  it('keeps the stored summary when fleet gave no headline', () => {
    expect(summaryOf(entry({ entityType: 'alert', entityId: 'a2', action: 'alert.triggered', summary: 'Fleet alert triggered' }), labels))
      .toBe('Fleet alert triggered');
  });
});
