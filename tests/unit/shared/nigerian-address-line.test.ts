import { describe, expect, it } from 'vitest';
import { NigerianAddressError, requireNigerianAddressLine } from '@shared/nigeria';

describe('requireNigerianAddressLine', () => {
  it('refuses a street line that names a place outside Nigeria', () => {
    expect(() => requireNigerianAddressLine('1600 Amphitheatre Parkway, Mountain View, CA 94043, USA', 'streetAddress'))
      .toThrow(NigerianAddressError);
  });

  it('keeps a Nigerian street line', () => {
    expect(requireNigerianAddressLine('12 Marina Road, Lagos Island', 'streetAddress')).toBe('12 Marina Road, Lagos Island');
  });
});
