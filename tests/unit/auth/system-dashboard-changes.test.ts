import { describe, expect, it } from 'vitest';
import {
  countCreatedInRange,
  monthOverMonthPercent,
  parseDashboardRange,
} from '../../../apps/auth/src/get-system-dashboard.use-case';

describe('system dashboard month-over-month changes', () => {
  it('compares this month additions with the previous closing total', () => {
    expect(monthOverMonthPercent(110, 10)).toBe(10);
    expect(monthOverMonthPercent(12, 2)).toBe(20);
    expect(monthOverMonthPercent(11, 1)).toBe(10);
  });

  it('returns null when there is no previous-month base', () => {
    expect(monthOverMonthPercent(0, 0)).toBeNull();
    expect(monthOverMonthPercent(5, 5)).toBeNull();
  });

  it('reports zero when nothing was added this month', () => {
    expect(monthOverMonthPercent(10, 0)).toBe(0);
  });
});

describe('system dashboard report period', () => {
  it('needs both bounds and a forward range', () => {
    expect(parseDashboardRange()).toBeNull();
    expect(() => parseDashboardRange('2026-12-01T00:00:00Z')).toThrow();
    expect(() => parseDashboardRange('nope', '2026-12-01T00:00:00Z')).toThrow();
    expect(() =>
      parseDashboardRange('2026-12-02T00:00:00Z', '2026-12-01T00:00:00Z'),
    ).toThrow();
  });

  it('counts only rows created inside the range, bounds included', () => {
    const range = parseDashboardRange(
      '2026-11-01T00:00:00.000Z',
      '2026-11-30T23:59:59.999Z',
    )!;
    const rows = [
      { createdAt: '2026-10-31T23:59:59.999Z' },
      { createdAt: '2026-11-01T00:00:00.000Z' },
      { createdAt: '2026-11-15T12:00:00.000Z' },
      { createdAt: '2026-11-30T23:59:59.999Z' },
      { createdAt: '2026-12-01T00:00:00.000Z' },
      { createdAt: 'not a date' },
    ];
    expect(countCreatedInRange(rows, range)).toBe(3);
  });
});
