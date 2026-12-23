import { describe, expect, it } from 'vitest';
import { NON_TENANT_ROLE_IDS, accountScopeOfRole } from '@shared/access';
import { Role } from '@shared/rbac';
import { AUTH_USERS_SCOPE_SQL } from '../../../apps/auth/src/migrations/Migration20261216130000';
import { InMemoryUserRepository } from '../../../apps/auth/src/contexts/auth/session/infrastructure/in-memory-user.repository';

describe('one account per email per app', () => {
  it('the unique index splits roles exactly as the code does', () => {
    for (const scope of ['admin', 'installer', 'partner'] as const) {
      expect(AUTH_USERS_SCOPE_SQL).toContain(`role_id in (${[...NON_TENANT_ROLE_IDS[scope]].sort((a, b) => a - b).join(', ')}) then '${scope}'`);
    }
  });

  it('maps roles to their identity, partners apart from installers, custom tenant roles to tenant', () => {
    expect([Role.SUPER_ADMIN, Role.INSTALLER, Role.DEVICE_PARTNER, Role.DISPATCHER, 'my-custom-role'].map(accountScopeOfRole))
      .toEqual(['admin', 'installer', 'partner', 'tenant', 'tenant']);
  });

  it('finds the account the email has in the app asked for', async () => {
    const users = new InMemoryUserRepository();
    await users.save({ id: 'tenant-acct', email: 'ada@x.com', passwordHash: 'h', role: Role.ENTERPRISE_ADMIN, tenantId: 't1' } as never);
    await users.save({ id: 'partner-acct', email: 'Ada@X.com', passwordHash: 'h', role: Role.DEVICE_PARTNER, tenantId: 'system' } as never);
    expect((await users.findByEmail('ada@x.com', 'tenant'))?.id).toBe('tenant-acct');
    await users.save({ id: 'installer-acct', email: 'ada@x.com', passwordHash: 'h', role: Role.INSTALLER, tenantId: 'system' } as never);
    expect((await users.findByEmail('ada@x.com', 'partner'))?.id).toBe('partner-acct');
    expect((await users.findByEmail('ada@x.com', 'installer'))?.id).toBe('installer-acct');
    expect(await users.findByEmail('ada@x.com', 'admin')).toBeNull();
  });
});

describe('an installer and a device partner with the same email', () => {
  it('a partner invite is not refused because the email is an installer', async () => {
    const { AdminDevicePartnersUseCases } = await import('@auth/device-partner/application/admin-device-partners.use-cases');
    const users = new InMemoryUserRepository();
    await users.save({ id: 'inst', email: 'ada@x.com', passwordHash: 'h', role: Role.INSTALLER, tenantId: 'system' } as never);
    const uc = new AdminDevicePartnersUseCases(
      { partner: async () => null } as never, null as never, null as never,
      { findByEmail: async () => ({ id: 'INS-1' }) } as never, { findByEmail: async () => null } as never, users as never,
      ...(Array(9).fill(null) as [never, never, never, never, never, never, never, never, never]),
    );
    await expect((uc as never as { assertEmailFree(e: string): Promise<void> }).assertEmailFree('ada@x.com')).resolves.toBeUndefined();
    await users.save({ id: 'dp', email: 'ada@x.com', passwordHash: 'h', role: Role.DEVICE_PARTNER, tenantId: 'system' } as never);
    await expect((uc as never as { assertEmailFree(e: string): Promise<void> }).assertEmailFree('ada@x.com')).rejects.toThrow();
  });

  it('accepting each invite links only its own record', async () => {
    const { InstallerAccountsAdapter } = await import('@auth/installation/infrastructure/accounts/installer-accounts.adapter');
    const saved: string[] = [];
    const partner = { id: 'p1', email: 'ada@x.com', status: 'invited', userId: null, contactName: 'Ada P', companyName: 'Ada Trackers' };
    const installer = { id: 'i1', email: 'ada@x.com', status: 'invited', userId: null, partnerId: 'p1', fullName: 'Ada I' };
    const adapter = new InstallerAccountsAdapter(
      { findByEmail: async () => installer, save: async () => void saved.push('installer') } as never,
      { partner: async () => partner, savePartner: async () => void saved.push('partner') } as never,
    );
    expect(await adapter.invited('ada@x.com', Role.INSTALLER)).toEqual({ fullName: 'Ada I', partnerName: 'Ada Trackers' });
    expect(await adapter.invited('ada@x.com', Role.DEVICE_PARTNER)).toEqual({ fullName: 'Ada P', partnerName: null });
    await adapter.activate('ada@x.com', 'u-inst', Role.INSTALLER);
    await adapter.activate('ada@x.com', 'u-dp', Role.DEVICE_PARTNER);
    expect(saved).toEqual(['installer', 'partner']);
  });
});
