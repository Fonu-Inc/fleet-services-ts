import { describe, expect, it } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import { EmailCheckRateLimitGuard, OnboardingApplicationRateLimitGuard } from '../../../apps/auth/src/contexts/onboarding';

const config = {
  auth: { onboardingRateLimitRps: 1, onboardingRateLimitBurst: 100, emailCheckRateLimitRps: 0.1, emailCheckRateLimitBurst: 2 },
} as never;
const from = (ip: string) => ({ switchToHttp: () => ({ getRequest: () => ({ ip }) }) }) as unknown as ExecutionContext;

describe('EmailCheckRateLimitGuard', () => {
  it('stops one address after its own, tighter allowance and leaves others alone', () => {
    const guard = new EmailCheckRateLimitGuard(config);
    expect(guard.canActivate(from('10.0.0.1'))).toBe(true);
    expect(guard.canActivate(from('10.0.0.1'))).toBe(true);
    expect(() => guard.canActivate(from('10.0.0.1'))).toThrow('Too many requests');
    expect(guard.canActivate(from('10.0.0.2'))).toBe(true);
  });

  it('leaves the rest of the application on the wider limit', () => {
    const guard = new OnboardingApplicationRateLimitGuard(config);
    for (let i = 0; i < 50; i += 1) expect(guard.canActivate(from('10.0.0.1'))).toBe(true);
  });
});
