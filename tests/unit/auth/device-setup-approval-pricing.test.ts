import { describe, expect, it, vi } from 'vitest';
import { DeviceSetupStockApprovalService } from '@auth/device-stock/application/services/device-setup-stock-approval.service';

const request = {
  id: 'r1', tenantId: 't1', referenceNumber: 'DVR-1', organisationName: 'Acme', requestingEmail: 'a@b.co',
  manufacturer: 'CNCOTE', model: 'TK003', quantity: 2,
} as never;

function setup(held: number) {
  const tx = {};
  const repo = {
    atomic: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
    allocate: vi.fn(), insert: vi.fn(), join: vi.fn(), markPaid: vi.fn(),
    row: vi.fn(async (id: string) => ({ id })),
    hold: vi.fn(async () => held),
    setupRequests: { decide: vi.fn() },
  };
  const checkouts = {
    setupRequestStatus: vi.fn(async () => 'under_review'),
    setupStockReview: vi.fn(async () => ({ model_id: 'm1', reviewed_mix: [{ modelId: 'm1', quantity: 2, replacement: false }], wait_for_remainder: true })),
    priceHeldSetupOffers: vi.fn(),
  };
  const pricing = { chargesFor: vi.fn(async (_t: string, qty: number) => ({ totalKobo: 5_500_000 * qty })) };
  const service = new DeviceSetupStockApprovalService(repo as never, checkouts as never, pricing as never);
  return { service, repo, checkouts, pricing };
}

describe('approving a device request', () => {
  it('prices the held devices and waits for the customer to pay', async () => {
    const { service, repo, checkouts, pricing } = setup(2);
    await service.approveSetupStock(request, 'u1', null, undefined, { partnerId: 'p1', imeis: ['358657106993442', '358657106993443'] });

    expect(pricing.chargesFor).toHaveBeenLastCalledWith('t1', 2, expect.anything());
    expect(checkouts.priceHeldSetupOffers).toHaveBeenCalledWith(expect.anything(), 'r1', 5_500_000);
    expect(repo.setupRequests.decide).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 'awaiting_payment', charges: { totalKobo: 11_000_000 } }));
    expect(repo.markPaid).not.toHaveBeenCalled();
  });

  it('still checks the price when everything is waitlisted', async () => {
    const { service, repo, pricing } = setup(0);
    await service.approveSetupStock(request, 'u1', null);

    expect(pricing.chargesFor).toHaveBeenCalledWith('t1', 1, expect.anything(), undefined);
    expect(repo.setupRequests.decide).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ charges: null }));
  });
});
