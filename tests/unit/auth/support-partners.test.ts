import { describe, expect, it } from 'vitest';
import { BackOfficeScope, inScope } from '../../../apps/auth/src/back-office-scope';
import { InMemorySupportPartnerAssignmentRepository } from '../../../apps/auth/src/support-partner-assignment.repository';
import { NotEnterpriseCustomerError, SupportPartnersUseCases } from '../../../apps/auth/src/support-partners.use-cases';
import { SupportTicketAccess } from '../../../apps/auth/src/contexts/support/application/use-cases/staff-support-tickets.use-cases';

const users: Record<string, { id: string; email: string; role: string; tenantId: string; accountStatus: string }> = {
  admin: { id: 'admin', email: 'a@x.com', role: 'SUPER_ADMIN', tenantId: 'system', accountStatus: 'enabled' },
  orders: { id: 'orders', email: 'o@x.com', role: 'ORDER_MANAGER', tenantId: 'system', accountStatus: 'enabled' },
  kemi: { id: 'kemi', email: 'k@x.com', role: 'CUSTOMER_SUPPORT_PARTNER', tenantId: 'system', accountStatus: 'enabled' },
  ade: { id: 'ade', email: 'd@x.com', role: 'CUSTOMER_SUPPORT_PARTNER', tenantId: 'system', accountStatus: 'enabled' },
  platform: { id: 'platform', email: 'p@x.com', role: 'PLATFORM_ADMIN', tenantId: 'system', accountStatus: 'enabled' },
};
const types: Record<string, string> = { acme: 'enterprise', fleetco: 'enterprise', solo: 'owner_operator', legacy: 'fleet_provider' };

function setup() {
  const assignments = new InMemorySupportPartnerAssignmentRepository();
  const tokens = { resolveAccessToken: (token: string) => ({ id: token }) } as never;
  const repo = {
    findById: async (id: string) => users[id] ?? null,
    findByRoles: async (roles: string[]) => Object.values(users).filter((u) => roles.includes(u.role)),
  } as never;
  const partners = new SupportPartnersUseCases(tokens, repo, assignments, { of: async (id: string) => types[id] ?? null } as never);
  const scope = new BackOfficeScope(assignments);
  const access = new SupportTicketAccess(tokens, repo, scope);
  return { assignments, partners, scope, access };
}

const ticket = (overrides: Record<string, unknown>) =>
  ({ reporterType: 'tenant_user', tenantId: 'acme', relatedTenantId: null, ...overrides }) as never;

describe('support partner assignment', () => {
  it('gives an enterprise customer one partner and refuses owner operators', async () => {
    const { partners, assignments } = setup();
    await partners.assignTenant('orders', 'acme', 'kemi');
    await partners.assignTenant('admin', 'acme', 'ade');
    expect((await assignments.findByTenant('acme'))?.partnerUserId).toBe('ade');
    await expect(partners.assignTenant('admin', 'solo', 'kemi')).rejects.toBeInstanceOf(NotEnterpriseCustomerError);
    await expect(partners.assignTenant('admin', 'legacy', 'kemi')).rejects.toBeInstanceOf(NotEnterpriseCustomerError);
    await expect(partners.assignTenant('kemi', 'fleetco', 'kemi')).rejects.toThrow();
    await expect(partners.assignTenant('platform', 'fleetco', 'kemi')).rejects.toThrow();
  });

  it('moves customers held by another partner when a partner list is replaced', async () => {
    const { partners, assignments } = setup();
    await partners.assignTenant('admin', 'acme', 'ade');
    await partners.setTenants('admin', 'kemi', ['acme', 'fleetco']);
    expect(await assignments.tenantsOf('kemi')).toEqual(['acme', 'fleetco']);
    expect(await assignments.tenantsOf('ade')).toEqual([]);
    expect((await partners.list('orders')).items.find((p) => p.id === 'kemi')?.tenantCount).toBe(2);
  });

  it('lets a partner read only their own list', async () => {
    const { partners } = setup();
    await partners.setTenants('admin', 'kemi', ['acme']);
    expect((await partners.tenantsOf('kemi', 'kemi')).tenantIds).toEqual(['acme']);
    await expect(partners.tenantsOf('kemi', 'ade')).rejects.toThrow();
  });
});

describe('back-office scope', () => {
  it('shows order management enterprise customers and a partner only theirs', async () => {
    const { partners, scope } = setup();
    await partners.setTenants('admin', 'kemi', ['acme']);
    const acme = { id: 'acme', organizationTypes: ['enterprise'] };
    const fleetco = { id: 'fleetco', organizationTypes: ['fleet_provider'] };
    const solo = { id: 'solo', organizationTypes: ['owner_operator'] };
    const orders = (await scope.of(users.orders))!;
    expect([acme, fleetco, solo].filter((t) => inScope(orders, t)).map((t) => t.id)).toEqual(['acme']);
    const kemi = (await scope.of(users.kemi))!;
    expect([acme, fleetco, solo].filter((t) => inScope(kemi, t)).map((t) => t.id)).toEqual(['acme']);
    expect(await scope.of(users.platform)).toBeNull();
  });

  it("limits a partner's tickets to their customers, installer and staff tickets by the related customer", async () => {
    const { partners, access } = setup();
    await partners.setTenants('admin', 'kemi', ['acme']);
    const { visible } = await access.resolve('kemi', 'no');
    expect(visible(ticket({}))).toBe(true);
    expect(visible(ticket({ tenantId: 'fleetco' }))).toBe(false);
    expect(visible(ticket({ reporterType: 'installer', tenantId: 'system', relatedTenantId: 'acme' }))).toBe(true);
    expect(visible(ticket({ reporterType: 'staff', tenantId: 'system', relatedTenantId: 'fleetco' }))).toBe(false);
    await expect(access.resolve('orders', 'no')).rejects.toThrow();
  });
});
