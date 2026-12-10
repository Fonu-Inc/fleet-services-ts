import { describe, expect, it, vi } from 'vitest';
import { AccessChangeNotifier, AccessResolver } from '../../../apps/auth/src/access-resolver';
import { AccessNotifyingUserRepository } from '../../../apps/auth/src/access-notifying-user.repository';
import { InMemoryPermissionRemovalRepository } from '../../../apps/auth/src/in-memory-permission-removal.repository';
import { InMemoryTenantRoleRepository } from '../../../apps/auth/src/in-memory-tenant-role.repository';
import { InMemoryUserRepository } from '../../../apps/auth/src/contexts/auth/session/infrastructure/in-memory-user.repository';

async function users(...seed: Array<{ id: string; role: string; tenantId: string; accountStatus?: 'enabled' | 'disabled' }>) {
  const repo = new InMemoryUserRepository();
  for (const u of seed) await repo.save({ ...u, email: `${u.id}@co.com`, passwordHash: 'x' });
  return repo;
}

describe('resolving what a user may do', () => {
  it('gives a tenant role its bundle in the tenant portal', async () => {
    const access = await new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository()).resolve(await users({ id: 'u1', role: 'DISPATCHER', tenantId: 't1' }), 'u1');

    expect(access).toMatchObject({ portal: 'tenant', tenantId: 't1', active: true });
    expect(access?.permissions).toContain('tenant.dispatch.manage');
    expect(access?.permissions).not.toContain('tenant.organization.manage');
  });

  it('puts an installer in the installer portal with its job permissions', async () => {
    const access = await new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository()).resolve(await users({ id: 'u1', role: 'INSTALLER', tenantId: 'system' }), 'u1');

    expect(access).toMatchObject({ portal: 'installer', active: true });
    expect(access?.permissions).toContain('installer.jobs.manage');
    expect(access?.permissions).not.toContain('installer.team.manage');
  });

  it('puts a device partner in the installer portal, watching jobs without running them', async () => {
    const access = await new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository()).resolve(await users({ id: 'u1', role: 'DEVICE_PARTNER', tenantId: 'system' }), 'u1');

    expect(access).toMatchObject({ portal: 'installer', active: true });
    expect(access?.permissions).toContain('installer.team.manage');
    expect(access?.permissions).not.toContain('installer.jobs.manage');
  });

  it('gives a system role held inside a tenant nothing', async () => {
    const access = await new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository()).resolve(await users({ id: 'u1', role: 'PLATFORM_ADMIN', tenantId: 't1' }), 'u1');

    expect(access).toMatchObject({ portal: 'tenant', permissions: [] });
  });

  it('marks a disabled account inactive and knows nothing of a deleted one', async () => {
    const repo = await users({ id: 'u1', role: 'OWNER_OPERATOR', tenantId: 't1', accountStatus: 'disabled' });
    const resolver = new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository());

    expect((await resolver.resolve(repo, 'u1'))?.active).toBe(false);
    expect(await resolver.resolve(repo, 'ghost')).toBeNull();
  });
});

describe('a change reaching every cache', () => {
  function wired(repo: InMemoryUserRepository) {
    const resolver = new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository());
    const bus = { publish: vi.fn(async () => {}) };
    const notifier = new AccessChangeNotifier(resolver, bus as never);
    return { resolver, bus, repo: new AccessNotifyingUserRepository(repo, notifier) };
  }

  it('applies a role change on the next lookup and tells the other services', async () => {
    const { resolver, bus, repo } = wired(await users({ id: 'u1', role: 'DISPATCHER', tenantId: 't1' }));
    await resolver.resolve(repo, 'u1');

    await repo.updateRole('u1', 'FINANCE_VIEWER');

    expect((await resolver.resolve(repo, 'u1'))?.permissions).toContain('tenant.financials.read');
    expect(bus.publish).toHaveBeenCalledWith('tm.system.access.changed', expect.objectContaining({ data: { userId: 'u1' } }));
  });

  it('suspends at once', async () => {
    const { resolver, repo } = wired(await users({ id: 'u1', role: 'OWNER_OPERATOR', tenantId: 't1' }));
    await resolver.resolve(repo, 'u1');

    await repo.updateAccountStatus('u1', 'disabled');

    expect((await resolver.resolve(repo, 'u1'))?.active).toBe(false);
  });
});

describe('concurrent lookups', () => {
  it('make one lookup, and a forget during it leaves nothing cached', async () => {
    const repo = await users({ id: 'u1', role: 'DISPATCHER', tenantId: 't1' });
    const findById = vi.spyOn(repo, 'findById');
    const resolver = new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository());

    await Promise.all([resolver.resolve(repo, 'u1'), resolver.resolve(repo, 'u1')]);
    expect(findById).toHaveBeenCalledTimes(1);

    resolver.forget('u1');
    const pending = resolver.resolve(repo, 'u1');
    resolver.forget('u1');
    await pending;
    await resolver.resolve(repo, 'u1');
    expect(findById).toHaveBeenCalledTimes(3);
  });

  it('refuses an owner operator, without caching, when the organisation lookup fails', async () => {
    const findByTenantId = vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue({ organizationType: 'enterprise' });
    const resolver = new AccessResolver(new InMemoryTenantRoleRepository(), new InMemoryPermissionRemovalRepository(), { findByTenantId } as never);
    const repo = await users({ id: 'u1', role: 'OWNER_OPERATOR', tenantId: 't1' });

    await expect(resolver.resolve(repo, 'u1')).rejects.toThrow('db down');
    const access = await resolver.resolve(repo, 'u1');
    expect(access?.permissions).not.toContain('tenant.organization.read');
  });
});
