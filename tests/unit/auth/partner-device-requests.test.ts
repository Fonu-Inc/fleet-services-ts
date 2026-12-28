import { describe, expect, it, vi } from 'vitest';
import { chosenUnitsProblem } from '@auth/device-partner/domain/partner-device-request';
import { candidatePartners } from '@auth/device-partner/domain/device-request-notice';
import { DeviceRequestRouting } from '@auth/device-partner/application/device-request-routing';
import { DevicePartnerStateError } from '@auth/device-partner/domain/device-partner';
import { PartnerDeviceRequestsUseCases } from '@auth/device-partner/application/partner-device-requests.use-cases';
import { OnboardingValidationError } from '@auth/onboarding/domain/onboarding-application.validation';

const IMEI_A = '358657106993442';
const IMEI_B = '358657106993459';
const IMEI_C = '358657106993467';
const unit = (imei: string, modelId = 'm1', state = 'available') => ({ imei, modelId, state });

describe('the units a partner picks', () => {
  const models = new Set(['m1']);
  const own = [unit(IMEI_A), unit(IMEI_B), unit(IMEI_C, 'm2'), unit('358657106993475', 'm1', 'held')];

  it('accepts exactly the quantity of its own free units of the model', () => {
    expect(chosenUnitsProblem({ quantity: 2, waitForRemainder: false }, [IMEI_A, IMEI_B], own, models)).toBeNull();
  });

  it('needs the full quantity unless the customer agreed to wait', () => {
    expect(chosenUnitsProblem({ quantity: 2, waitForRemainder: false }, [IMEI_A], own, models)?.kind).toBe('count');
    expect(chosenUnitsProblem({ quantity: 2, waitForRemainder: true }, [IMEI_A], own, models)).toBeNull();
    expect(chosenUnitsProblem({ quantity: 1, waitForRemainder: false }, [IMEI_A, IMEI_B], own, models)?.kind).toBe('count');
    expect(chosenUnitsProblem({ quantity: 2, waitForRemainder: false }, [IMEI_A, IMEI_A], own, models)?.kind).toBe('count');
    expect(chosenUnitsProblem({ quantity: 1, waitForRemainder: true }, [], own, models)?.kind).toBe('count');
  });

  it('accepts none or some picks when the system fills the rest, but never too many or repeats', () => {
    expect(chosenUnitsProblem({ quantity: 2, waitForRemainder: false }, [], own, models, true)).toBeNull();
    expect(chosenUnitsProblem({ quantity: 2, waitForRemainder: false }, [IMEI_A], own, models, true)).toBeNull();
    expect(chosenUnitsProblem({ quantity: 1, waitForRemainder: false }, [IMEI_A, IMEI_B], own, models, true)?.kind).toBe('count');
    expect(chosenUnitsProblem({ quantity: 2, waitForRemainder: false }, [IMEI_A, IMEI_A], own, models, true)?.kind).toBe('count');
    expect(chosenUnitsProblem({ quantity: 2, waitForRemainder: false }, ['358657106993475'], own, models, true)?.kind).toBe('unavailable');
  });

  it('refuses units that are not its own, of another model, or no longer free', () => {
    expect(chosenUnitsProblem({ quantity: 1, waitForRemainder: false }, ['490154203237518'], own, models)?.kind).toBe('not_owned');
    expect(chosenUnitsProblem({ quantity: 1, waitForRemainder: false }, [IMEI_C], own, models)?.kind).toBe('wrong_model');
    expect(chosenUnitsProblem({ quantity: 1, waitForRemainder: false }, ['358657106993475'], own, models)?.kind).toBe('unavailable');
  });

});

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
    const approval = { enabled: true, approvePartnerUnits: vi.fn(async (_r: unknown, _u: string, _n: unknown, c: { imeis: string[]; fillRest?: boolean }) => (c.fillRest ? 2 : c.imeis.length)) };
    const requests = { findById: vi.fn(async () => ({ id: 'r1', status: requestStatus })) };
    const activity = { record: vi.fn() };
    const uc = new PartnerDeviceRequestsUseCases(
      repo as never, {} as never, {} as never, {} as never, activity as never, requests as never, approval as never,
    );
    vi.spyOn(uc as never, 'caller').mockResolvedValue({ partner: { id: 'p1' }, userId: 'u1', email: 'p@x.test' } as never);
    return { uc, repo, approval, activity };
  }

  it('lists a waiting request with the units it can pick', async () => {
    const { uc } = setup();
    const { requests } = await uc.list('t');
    expect(requests.map((r) => [r.id, r.availableImeis])).toEqual([['r1', [IMEI_A]]]);
  });

  it('holds exactly the picked units for the partner', async () => {
    const { uc, approval } = setup();
    await uc.approve('t', 'r1', { imeis: [IMEI_A] }).catch(() => undefined);
    expect(approval.approvePartnerUnits).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 'u1', null, { partnerId: 'p1', imeis: [IMEI_A], fillRest: false });
  });

  it('refuses a bad pick before holding anything', async () => {
    const { uc, approval } = setup();
    await expect(uc.approve('t', 'r1', { imeis: [] })).rejects.toBeInstanceOf(OnboardingValidationError);
    expect(approval.approvePartnerUnits).not.toHaveBeenCalled();
  });

  it('lets the system assign the rest and logs how many were picked and assigned', async () => {
    const { uc, approval, activity } = setup([{ ...waiting, quantity: 2 }]);
    await uc.approve('t', 'r1', { imeis: [], fillRest: true }).catch(() => undefined);
    expect(approval.approvePartnerUnits).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }), 'u1', null, { partnerId: 'p1', imeis: [], fillRest: true });
    expect(activity.record).toHaveBeenCalledWith(expect.objectContaining({
      summary: 'DVR-598241 approved with 2 units: 0 picked, 2 assigned by the system',
      metadata: { partnerId: 'p1', picked: 0, assigned: 2 },
    }));
  });

  it('answers conflict once another partner has taken it', async () => {
    const { uc } = setup([], 'awaiting_payment');
    await expect(uc.approve('t', 'r1', { imeis: [IMEI_A] })).rejects.toBeInstanceOf(DevicePartnerStateError);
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
