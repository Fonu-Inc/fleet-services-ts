import { describe, expect, it } from 'vitest';
import { EmailPolicy, isDisposableEmail, isPlusEmail } from '../../../apps/auth/src/email-policy';
import type { FeatureFlagsService } from '../../../apps/auth/src/feature-flags.service';

const flags = (on: string[]) => ({ isOn: async (key: string) => on.includes(key) }) as unknown as FeatureFlagsService;

describe('EmailPolicy', () => {
  it('spots disposable domains and their subdomains', () => {
    expect(isDisposableEmail('a@mailinator.com')).toBe(true);
    expect(isDisposableEmail('a@x.yopmail.com')).toBe(true);
    expect(isDisposableEmail('a@gmail.com')).toBe(false);
  });

  it('spots plus aliases in the local part only', () => {
    expect(isPlusEmail('ada+owner@gmail.com')).toBe(true);
    expect(isPlusEmail('ada@gmail.com')).toBe(false);
  });

  it('refuses each kind only while its flag is on', async () => {
    const on = new EmailPolicy(flags(['block_disposable_emails', 'block_plus_emails']));
    await expect(on.assertAllowed('a@mailinator.com')).rejects.toMatchObject({ field: 'businessEmail' });
    await expect(on.assertAllowed('a+b@gmail.com', 'billingEmail')).rejects.toMatchObject({ field: 'billingEmail' });
    await expect(on.assertAllowed('a@gmail.com')).resolves.toBeUndefined();

    const off = new EmailPolicy(flags([]));
    await expect(off.assertAllowed('a@mailinator.com')).resolves.toBeUndefined();
    await expect(off.assertAllowed('a+b@gmail.com')).resolves.toBeUndefined();
  });
});
