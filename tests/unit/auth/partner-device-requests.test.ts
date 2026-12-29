import { describe, expect, it, vi } from 'vitest';
import { candidatePartners } from '@auth/device-partner/domain/device-request-notice';
import { DeviceRequestRouting } from '@auth/device-partner/application/device-request-routing';
import { PartnerDeviceRequestsUseCases } from '@auth/device-partner/application/partner-device-requests.use-cases';
import { DeviceOrderError } from '../../../apps/auth/src/contexts/device-orders/domain/device-order-errors';

const IMEI_A = '358657106993442';
const unit = (imei: string, modelId = 'm1', state = 'available') => ({ imei, modelId, state });

describe('a partner deciding a customer device request', () => {
  const waiting = {
    id: 'r1', referenceNumber: 'DVR-598241', organisation: 'Acme', requestingEmail: 'ops@acme.test', requester: 'Acme', tenantType: 'enterprise',
    quantity: 1, manufacturer: 'CNCOTE', model: 'TK003', state: 'Lagos', city: 'Ikeja', pickupLocationName: null, stockModelId: 'cat-1',
    waitForRemainder: false, status: 'under_review', decisionNote: null, heldImeis: [] as string[], createdAt: new Date(),
  };

  function setup(rows: (typeof waiting)[] = [waiting], requestStatus = 'under_review') {
    const repo = {
      partnerDeviceRequests: vi.fn(async () => rows),
      models: vi.fn(async () => [{ id: 'm1', catalogId: 'cat-1', manufacturer: 'CNCOTE', model: 'TK003', status: 'approved' }]),
      stockByModel: vi.fn(async () => [{ model_id: 'm1', available: 1 }]),
      ownUnits: vi.fn(async () => [unit(IMEI_A)]),
    };
    const requests = { findById: vi.fn(async () => ({ id: 'r1', status: requestStatus })) };
    const activity = { record: vi.fn() };
    const uc = new PartnerDeviceRequestsUseCases(
      repo as never, {} as never, {} as never, {} as never, activity as never, requests as never, {} as never,
    );
    vi.spyOn(uc as never, 'caller').mockResolvedValue({ partner: { id: 'p1' }, userId: 'u1', email: 'p@x.test' } as never);
    return { uc, repo, activity };
  }

  it('lists a waiting request with the units it can pick', async () => {
    const { uc } = setup();
    const { requests } = await uc.list('t');
    expect(requests.map((r) => [r.id, r.availableImeis])).toEqual([['r1', [IMEI_A]]]);
  });

  it('refuses the old approval with ORDERS_ARE_PAY_FIRST and holds or logs nothing', async () => {
    const { uc, repo, activity } = setup();
    const refused = await uc.approve('t', 'r1', { imeis: [IMEI_A], fillRest: true }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(DeviceOrderError);
    expect(refused).toMatchObject({ code: 'ORDERS_ARE_PAY_FIRST' });
    expect((refused as DeviceOrderError).getStatus()).toBe(409);
    expect(repo.ownUnits).not.toHaveBeenCalled();
    expect(activity.record).not.toHaveBeenCalled();
  });
});

describe('routing a request between partners and the platform', () => {
  const request = { stockModelId: 'cat-1', manufacturer: 'CNCOTE', model: 'TK003' };
  const stocked = [
    { partnerId: 'p1', catalogId: 'cat-1', manufacturer: 'CNCOTE', model: 'TK003' },
    { partnerId: 'p2', catalogId: null, manufacturer: 'cncote ', model: 'tk003' },
    { partnerId: 'p3', catalogId: 'cat-9', manufacturer: 'Other', model: 'X1' },
  ];

  it('offers it to every partner with the model in stock', () => {
    expect(candidatePartners(request, stocked)).toEqual(['p1', 'p2']);
  });

  it('leaves it to the platform when no partner can fill it', async () => {
    const repo = {
      enabled: true,
      requestModels: vi.fn(async () => [{ id: 'r1', status: 'under_review', ...request }, { id: 'r2', status: 'under_review', ...request, stockModelId: null, manufacturer: 'Teltonika', model: 'FMB920' }]),
      stockedModels: vi.fn(async () => stocked),
    };
    expect([...(await new DeviceRequestRouting(repo as never).needsPlatform(['r1', 'r2']))]).toEqual(['r2']);
    repo.stockedModels.mockResolvedValue([]);
    expect([...(await new DeviceRequestRouting(repo as never).needsPlatform(['r1', 'r2']))]).toEqual(['r1', 'r2']);
  });
});
