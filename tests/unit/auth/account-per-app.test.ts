import { describe, expect, it } from 'vitest';
import { NON_TENANT_ROLE_IDS, portalOfRole } from '@shared/access';
import { Role } from '@shared/rbac';
import { AUTH_USERS_PORTAL_SQL } from '../../../apps/auth/src/migrations/Migration20261210090000';
import { InMemoryUserRepository } from '../../../apps/auth/src/contexts/auth/session/infrastructure/in-memory-user.repository';

describe('one account per email per app', () => {
  it('the unique index splits roles exactly as the code does', () => {
    expect(AUTH_USERS_PORTAL_SQL).toContain(`role_id in (${[...NON_TENANT_ROLE_IDS.admin].sort((a, b) => a - b).join(', ')}) then 'admin'`);
    expect(AUTH_USERS_PORTAL_SQL).toContain(`role_id in (${[...NON_TENANT_ROLE_IDS.installer].sort((a, b) => a - b).join(', ')}) then 'installer'`);
  });

  it('maps roles to their app, custom tenant roles to tenant', () => {
    expect([portalOfRole(Role.SUPER_ADMIN), portalOfRole(Role.DEVICE_PARTNER), portalOfRole(Role.DISPATCHER), portalOfRole('my-custom-role')])
      .toEqual(['admin', 'installer', 'tenant', 'tenant']);
  });

  it('finds the account the email has in the app asked for', async () => {
    const users = new InMemoryUserRepository();
    await users.save({ id: 'tenant-acct', email: 'ada@x.com', passwordHash: 'h', role: Role.ENTERPRISE_ADMIN, tenantId: 't1' } as never);
    await users.save({ id: 'partner-acct', email: 'Ada@X.com', passwordHash: 'h', role: Role.DEVICE_PARTNER, tenantId: 'system' } as never);
    expect((await users.findByEmail('ada@x.com', 'tenant'))?.id).toBe('tenant-acct');
    expect((await users.findByEmail('ada@x.com', 'installer'))?.id).toBe('partner-acct');
    expect(await users.findByEmail('ada@x.com', 'admin')).toBeNull();
  });
});
