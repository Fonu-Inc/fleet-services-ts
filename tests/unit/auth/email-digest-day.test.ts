import { describe, expect, it } from 'vitest';
import { previousLagosDay } from '../../../apps/auth/src/email-digest.service';

describe('previousLagosDay', () => {
  it('is yesterday in Lagos, from 23:00 UTC to 23:00 UTC', () => {
    expect(previousLagosDay(new Date('2026-12-10T07:00:00Z'))).toEqual({
      day: '2026-12-09',
      from: new Date('2026-12-08T23:00:00Z'),
      to: new Date('2026-12-09T23:00:00Z'),
    });
  });

  it('rolls over at Lagos midnight, not UTC midnight', () => {
    expect(previousLagosDay(new Date('2026-12-10T23:30:00Z')).day).toBe('2026-12-10');
  });
});
