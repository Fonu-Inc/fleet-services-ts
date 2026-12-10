import { describe, expect, it } from 'vitest';
import { applySimReading } from '@auth/sims/application/use-cases/record-sim-readings.use-case';
import { newUnassignedSim } from '@auth/sims/domain/system-sim-input';

const sim = () => newUnassignedSim({ iccid: '8923400000000000001', msisdn: '+2348030000001' });

describe('applySimReading', () => {
  it('marks usage as reported and keeps fields the reading leaves out', () => {
    const next = applySimReading({ ...sim(), networkType: '4G' }, { iccid: 'x', dataUsageMb: 120.5, observedAt: '2026-12-10T10:00:00Z' })!;
    expect(next).toMatchObject({ dataUsageMb: 120.5, networkType: '4G', signalStrength: null });
    expect(next.usageReportedAt?.toISOString()).toBe('2026-12-10T10:00:00.000Z');
  });

  it('ignores a reading older than the stored one', () => {
    const reported = { ...sim(), usageReportedAt: new Date('2026-12-10T10:00:00Z') };
    expect(applySimReading(reported, { iccid: 'x', dataUsageMb: 5, observedAt: '2026-12-10T09:00:00Z' })).toBeNull();
  });

  it('never moves last activity backwards', () => {
    const active = { ...sim(), lastActivity: new Date('2026-12-10T12:00:00Z') };
    const next = applySimReading(active, { iccid: 'x', lastActivity: '2026-12-10T11:00:00Z', observedAt: '2026-12-10T12:30:00Z' })!;
    expect(next.lastActivity?.toISOString()).toBe('2026-12-10T12:00:00.000Z');
  });
});
