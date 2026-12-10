import { describe, expect, it } from 'vitest';
import { SystemSessionPolicyAdapter } from '../../../apps/auth/src/system-session-policy.adapter';

function adapter(platform: number | null, own: number | null) {
  const system = { get: async () => ({ security: { sessionTimeoutMinutes: platform } }) };
  const organizations = {
    findByTenantId: async () => ({ security: { sessionTimeoutMinutes: own } }),
  };
  return new SystemSessionPolicyAdapter(system as never, organizations as never);
}

describe('tenant session timeout', () => {
  it('applies the lower of the platform and the tenant timeout', async () => {
    await expect(adapter(60, 15).idleTimeoutMinutes('t1')).resolves.toBe(15);
    await expect(adapter(30, 120).idleTimeoutMinutes('t1')).resolves.toBe(30);
  });

  it('follows the platform when the tenant set none, and ignores the tenant without one', async () => {
    await expect(adapter(30, null).idleTimeoutMinutes('t1')).resolves.toBe(30);
    await expect(adapter(30, 15).idleTimeoutMinutes()).resolves.toBe(30);
  });

  it('uses the tenant timeout when the platform has none', async () => {
    await expect(adapter(null, 60).idleTimeoutMinutes('t1')).resolves.toBe(60);
  });
});
