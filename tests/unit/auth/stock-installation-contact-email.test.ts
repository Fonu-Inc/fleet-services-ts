import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { checkedContactEmail, checkedNotes } from '@auth/device-stock/application/services/stock-installation.service';

describe('the booking contact email', () => {
  it('is optional', () => {
    expect(checkedContactEmail(undefined)).toBeNull();
    expect(checkedContactEmail('   ')).toBeNull();
  });

  it('keeps a valid email, trimmed', () => {
    expect(checkedContactEmail(' site@acme.test ')).toBe('site@acme.test');
  });

  it('refuses something that is not an email', () => {
    expect(() => checkedContactEmail('not-an-email')).toThrow(BadRequestException);
    expect(() => checkedContactEmail(`${'a'.repeat(250)}@x.co`)).toThrow(BadRequestException);
  });
});

describe('the booking notes', () => {
  it('are optional and trimmed', () => {
    expect(checkedNotes(undefined)).toBeNull();
    expect(checkedNotes('  Gate code 4471  ')).toBe('Gate code 4471');
  });

  it('refuse more than 1000 characters', () => {
    expect(() => checkedNotes('a'.repeat(1001))).toThrow(BadRequestException);
  });
});
