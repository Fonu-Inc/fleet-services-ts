import { describe, expect, it, vi } from 'vitest';
import { PartnerPortalUseCases } from '@auth/device-partner/application/partner-portal.use-cases';
import { AdminDevicePartnersUseCases } from '@auth/device-partner/application/admin-device-partners.use-cases';
import type { StoredPartnerModel } from '@auth/device-partner/domain/device-partner';

const INPUT = { brand: 'Acme', manufacturer: 'Acme', model: 'X1', deviceType: 'GPS Tracker', features: [], commands: [] };

function portal() {
  let saved: StoredPartnerModel | null = null;
  const repo = {
    modelByPair: async () => null,
    model: async () => saved,
    saveModel: vi.fn(async (m: StoredPartnerModel) => { saved = m; }),
  };
  const args = Array(18).fill(null) as ConstructorParameters<typeof PartnerPortalUseCases>;
  args[0] = repo as never;
  const uc = new PartnerPortalUseCases(...args);
  vi.spyOn(uc as never, 'caller').mockResolvedValue({ partner: { id: 'p1' }, userId: 'u1' } as never);
  vi.spyOn(uc as never, 'audit').mockResolvedValue(undefined as never);
  vi.spyOn(uc as never, 'platformOf').mockResolvedValue((() => undefined) as never);
  vi.spyOn(uc as never, 'ownModel').mockImplementation(async () => saved as never);
  return { uc, current: () => saved! };
}

describe('partner model drafts', () => {
  it('saves a draft without sending it for approval, keeps it a draft on edit, and sends it when asked', async () => {
    const { uc, current } = portal();
    await uc.createModel('t', { ...INPUT, draft: true });
    expect(current().status).toBe('draft');
    await uc.updateModel('t', current().id, { wiringNotes: 'Red to 12V' });
    expect(current()).toMatchObject({ status: 'draft', wiringNotes: 'Red to 12V' });
    await uc.updateModel('t', current().id, { draft: false });
    expect(current().status).toBe('waiting');
    await uc.updateModel('t', current().id, { draft: true });
    expect(current().status).toBe('draft');
  });

  it('sends a model for approval when draft is left out', async () => {
    const { uc, current } = portal();
    await uc.createModel('t', INPUT);
    expect(current().status).toBe('waiting');
    await expect(uc.createModel('t', { ...INPUT, draft: 'maybe' })).rejects.toThrow('draft must be true or false');
  });

  it('never takes an approved model back to a draft', async () => {
    const { uc, current } = portal();
    await uc.createModel('t', INPUT);
    Object.assign(current(), { status: 'approved' });
    await expect(uc.updateModel('t', current().id, { draft: true })).rejects.toThrow('cannot go back to being a draft');
  });
});

describe('admin and drafts', () => {
  it('does not list, open or approve a draft', async () => {
    const draft = { id: 'm1', partnerId: 'p1', status: 'draft', photoKeys: [], commands: [], catalogId: null, features: [], setupSequence: [], createdAt: new Date(), updatedAt: new Date() } as unknown as StoredPartnerModel;
    const waiting = { ...draft, id: 'm2', status: 'waiting', companyName: 'Acme Ltd' };
    const uc = new AdminDevicePartnersUseCases(...(Array(20).fill(null) as ConstructorParameters<typeof AdminDevicePartnersUseCases>));
    Object.assign(uc, { repo: { models: async () => [{ ...draft, companyName: 'Acme Ltd' }, waiting], model: async () => draft } });
    vi.spyOn(uc as never, 'staff').mockResolvedValue({ id: 'a1' } as never);
    vi.spyOn(uc as never, 'platformOf').mockResolvedValue((() => undefined) as never);
    expect((await uc.models('t')).items.map((m) => m.id)).toEqual(['m2']);
    await expect(uc.model('t', 'm1')).rejects.toThrow();
    await expect(uc.approveModel('t', 'm1')).rejects.toThrow();
  });
});
