import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { checkedContactEmail } from '@auth/device-stock/application/services/stock-installation.service';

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
