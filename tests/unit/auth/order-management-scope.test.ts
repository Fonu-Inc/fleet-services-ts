import { describe, expect, it, vi } from 'vitest';
import { ListOnboardingApplicationsUseCase } from '../../../apps/auth/src/contexts/onboarding/application/use-cases/review-onboarding-application.use-cases';
import { SupportPartnerTicketHandover } from '../../../apps/auth/src/contexts/support/application/services/support-partner-ticket-handover.service';
import { InMemorySupportTicketRepository } from '../../../apps/auth/src/contexts/support/infrastructure/persistence/in-memory-support-ticket.repository';
import { seesApplication } from '../../../apps/auth/src/system-authz';
import { customersInScope } from '../../../apps/auth/src/visible-customers';

const users: Record<string, { id: string; email: string; role: string; tenantId: string; accountStatus: string }> = {
  admin: { id: 'admin', email: 'a@x.com', role: 'SUPER_ADMIN', tenantId: 'system', accountStatus: 'enabled' },
  orders: { id: 'orders', email: 'o@x.com', role: 'ORDER_MANAGER', tenantId: 'system', accountStatus: 'enabled' },
  kemi: { id: 'kemi', email: 'k@x.com', role: 'CUSTOMER_SUPPORT_PARTNER', tenantId: 'system', accountStatus: 'enabled' },
};
const tokens = { resolveAccessToken: (token: string) => ({ id: token }) } as never;
const userRepo = { findById: async (id: string) => users[id] ?? null } as never;

describe('Order management on onboarding applications', () => {
  function list() {
    const findForReview = vi.fn(async () => ({ items: [], total: 0 }));
    const useCase = new ListOnboardingApplicationsUseCase({ findForReview } as never, tokens, userRepo);
    return { useCase, findForReview };
  }

  it('lists enterprise applications only', async () => {
    const { useCase, findForReview } = list();
    await useCase.execute('orders', {});
    expect(findForReview).toHaveBeenCalledWith(expect.objectContaining({ applicantType: 'enterprise' }));
  });

  it('answers an owner-operator filter with nothing rather than enterprise rows', async () => {
    const { useCase, findForReview } = list();
    const result = await useCase.execute('orders', { applicantType: 'owner_operator' });
    expect(result.data.items).toEqual([]);
    expect(findForReview).not.toHaveBeenCalled();
  });

  it('leaves platform staff unfiltered and refuses a support partner', async () => {
    const { useCase, findForReview } = list();
    await useCase.execute('admin', {});
    expect(findForReview).toHaveBeenCalledWith(expect.objectContaining({ applicantType: undefined }));
    await expect(useCase.execute('kemi', {})).rejects.toThrow('not permitted');
  });

  it('reads an owner-operator application as out of scope', () => {
    expect(seesApplication({ role: 'ORDER_MANAGER' }, { applicantType: 'owner_operator' })).toBe(false);
    expect(seesApplication({ role: 'ORDER_MANAGER' }, { applicantType: 'enterprise' })).toBe(true);
    expect(seesApplication({ role: 'SUPER_ADMIN' }, { applicantType: 'owner_operator' })).toBe(true);
  });
});

describe('Customers in scope for device requests', () => {
  const tenants = { listVisible: async () => [{ id: 'acme' }, { id: 'fleetco' }] } as never;
  const scope = (token: string) =>
    customersInScope({
      accessToken: token,
      tokenService: tokens,
      users: userRepo,
      tenants,
      backOfficeRoles: ['ORDER_MANAGER'],
      forbiddenMessage: 'not permitted',
    });

  it('gives platform staff every customer and order management its enterprise customers', async () => {
    expect(await scope('admin')).toBeNull();
    expect([...((await scope('orders')) ?? [])]).toEqual(['acme', 'fleetco']);
  });

  it('refuses a role outside the list', async () => {
    await expect(scope('kemi')).rejects.toThrow('not permitted');
  });
});

describe('Support partner ticket handover', () => {
  function ticket(id: string, tenantId: string, assignedTo: string | null, status = 'open') {
    const at = new Date('2026-12-01');
    return {
      id, ticketNumber: 1, tenantId, reporterType: 'tenant_user', reporterId: null, relatedTenantId: null,
      relatedOrderId: null, issueCode: null, callbackPhone: null, category: 'other', subject: 's', description: 'd',
      status, priority: 'medium', channel: null, otherChannel: null, contextType: 'none', contextId: null,
      contextSnapshot: null, escalatedTo: null, escalatedReferenceId: null, escalationNotes: null, escalatedAt: null,
      escalatedBy: null, assignedTo, createdBy: 'u', resolvedAt: null, closedAt: null, createdAt: at, updatedAt: at,
    } as never;
  }

  it('moves only the open tickets the old partner held for that customer', async () => {
    const repo = new InMemorySupportTicketRepository();
    await repo.save(ticket('t1', 'acme', 'kemi'));
    await repo.save(ticket('t2', 'acme', 'kemi', 'resolved'));
    await repo.save(ticket('t3', 'acme', 'admin'));
    await repo.save(ticket('t4', 'fleetco', 'kemi'));

    const moved = await new SupportPartnerTicketHandover(repo).move('kemi', 'ade', ['acme']);

    expect(moved).toBe(1);
    expect((await repo.findById('t1'))?.assignedTo).toBe('ade');
    expect((await repo.findById('t2'))?.assignedTo).toBe('kemi');
    expect((await repo.findById('t3'))?.assignedTo).toBe('admin');
    expect((await repo.findById('t4'))?.assignedTo).toBe('kemi');
  });

  it('returns a removed partner\'s open tickets to the queue', async () => {
    const repo = new InMemorySupportTicketRepository();
    await repo.save(ticket('t1', 'acme', 'kemi'));
    await repo.save(ticket('t2', 'fleetco', 'kemi'));

    await new SupportPartnerTicketHandover(repo).move('kemi', null);

    expect((await repo.findById('t1'))?.assignedTo).toBeNull();
    expect((await repo.findById('t2'))?.assignedTo).toBeNull();
  });
});
