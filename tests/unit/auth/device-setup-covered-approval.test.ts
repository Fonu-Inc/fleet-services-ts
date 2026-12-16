import { describe, expect, it, vi } from 'vitest';
import { DeviceSetupStockApprovalService } from '@auth/device-stock/application/services/device-setup-stock-approval.service';

const request = {
  id: 'r1', tenantId: 't1', referenceNumber: 'DVR-1', organisationName: 'Acme', requestingEmail: 'a@b.co',
  manufacturer: 'CNCOTE', model: 'TK003', quantity: 1,
} as never;

function setup(covered: boolean) {
  const tx = {};
  const repo = {
    atomic: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    allocate: vi.fn(), insert: vi.fn(), join: vi.fn(), markPaid: vi.fn(),
    row: vi.fn(async (id: string) => ({ id })),
    hold: vi.fn(async () => 1),
    setupRequests: { decide: vi.fn() },
  };
  const checkouts = {
    setupRequestStatus: vi.fn(async () => 'under_review'),
    setupStockReview: vi.fn(async () => ({ model_id: 'm1', reviewed_mix: [{ modelId: 'm1', quantity: 1, replacement: false }], wait_for_remainder: false })),
    priceHeldSetupOffers: vi.fn(),
    heldSetupOffers: vi.fn(async () => ['o1']),
    dropOfferEmails: vi.fn(),
    heldTenantSetupRequests: vi.fn(async () => [{ id: 'r1', tenant_id: 't1' }]),
    paidSetupOffer: vi.fn(async () => ({ id: 'r1', tenant_id: 't1', quantity: 1, paid_at: new Date('2026-12-16T10:00:00Z') })),
  };
  const pricing = {
    coveredBySubscription: vi.fn(async () => covered),
    chargesFor: vi.fn(async (_t: string, qty: number) => ({ totalKobo: 100 * qty })),
    activateFirstStockPurchase: vi.fn(),
  };
  const purchases = { syncPaidSetup: vi.fn() };
  const service = new DeviceSetupStockApprovalService(repo as never, checkouts as never, pricing as never, purchases as never);
  return { service, repo, checkouts, pricing, purchases };
}

describe('approving a device request', () => {
  it('charges nothing to a subscribed customer and settles the held units at once', async () => {
    const { service, repo, checkouts, pricing, purchases } = setup(true);
    await service.approveSetupStock(request, 'u1', null, undefined, { partnerId: 'p1', imeis: ['358657106993442'] });

    expect(pricing.chargesFor).not.toHaveBeenCalled();
    expect(checkouts.priceHeldSetupOffers).not.toHaveBeenCalled();
    expect(repo.setupRequests.decide).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ charges: null }));
    expect(repo.markPaid).toHaveBeenCalledWith('o1', expect.anything());
    expect(checkouts.dropOfferEmails).toHaveBeenCalledWith(expect.anything(), ['o1']);
    expect(pricing.activateFirstStockPurchase).toHaveBeenCalledWith(expect.anything(), 't1', 1, expect.any(Date));
    expect(purchases.syncPaidSetup).toHaveBeenCalledWith('r1', expect.anything(), 'Covered by subscription');
  });

  it('prices and waits for payment when the customer has no active subscription', async () => {
    const { service, repo, checkouts, pricing, purchases } = setup(false);
    await service.approveSetupStock(request, 'u1', null);

    expect(pricing.chargesFor).toHaveBeenCalledTimes(2);
    expect(checkouts.priceHeldSetupOffers).toHaveBeenCalledWith(expect.anything(), 'r1', 100);
    expect(repo.markPaid).not.toHaveBeenCalled();
    expect(purchases.syncPaidSetup).not.toHaveBeenCalled();
  });

  it('settles units the waitlist later holds for a subscribed customer, and leaves others priced', async () => {
    const covered = setup(true);
    await covered.service.settleCoveredWaitlist();
    expect(covered.repo.markPaid).toHaveBeenCalledWith('o1', expect.anything());
    expect(covered.checkouts.dropOfferEmails).toHaveBeenCalledWith(expect.anything(), ['o1']);

    const paying = setup(false);
    await paying.service.settleCoveredWaitlist();
    expect(paying.repo.markPaid).not.toHaveBeenCalled();
  });
});
