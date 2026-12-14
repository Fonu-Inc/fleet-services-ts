import { describe, expect, it, vi } from 'vitest';
import { PartnerPortalUseCases } from '@auth/device-partner/application/partner-portal.use-cases';
import { AdminDevicePartnersUseCases } from '@auth/device-partner/application/admin-device-partners.use-cases';
import { deviceApprovalAlert } from '@auth/device-partner/application/device-approval-alerts.service';
import type { StoredPartnerModel } from '@auth/device-partner/domain/device-partner';

const live = (): StoredPartnerModel => ({
  id: 'm1', partnerId: 'p1', catalogId: 'c1', brand: 'Teltonika', manufacturer: 'Teltonika', model: 'FMB920', deviceType: 'GPS Tracker',
  features: ['gps'], wiringNotes: 'Red to 12V', commands: [{ name: 'Reset', command: 'cpureset', description: '' }], setupSequence: ['Reset'],
  photoKeys: [], status: 'approved', rejectionReason: null, reviewedBy: 'a1', reviewedAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
  version: 1, smsPasswordEnc: null, pendingRevision: null, revisionRejectionReason: null,
} as unknown as StoredPartnerModel);

function portal(model: StoredPartnerModel) {
  const repo = { model: async () => model, saveModel: vi.fn(async (m: StoredPartnerModel) => { model = m; }) };
  const cipher = { encrypt: (v: string) => ({ ciphertext: `enc:${v}`, preview: '' }) };
  const args = Array(16).fill(null) as ConstructorParameters<typeof PartnerPortalUseCases>;
  args[0] = repo as never;
  args[13] = cipher as never;
  const uc = new PartnerPortalUseCases(...args);
  vi.spyOn(uc as never, 'caller').mockResolvedValue({ partner: { id: 'p1' } } as never);
  return { uc, current: () => model };
}

describe('approved model edits', () => {
  it('wait as the next version while the live one stays', async () => {
    const { uc, current } = portal(live());
    const view = await uc.updateModel('t', 'm1', { wiringNotes: 'Red to ACC', smsPassword: 'abc123' });
    expect(current()).toMatchObject({ version: 1, wiringNotes: 'Red to 12V', smsPasswordEnc: null, status: 'approved' });
    expect(current().pendingRevision).toMatchObject({ version: 2, wiringNotes: 'Red to ACC', smsPasswordEnc: 'enc:abc123' });
    expect(view).toMatchObject({ version: 1, smsPasswordSet: false, pendingRevision: { version: 2, smsPasswordSet: true } });
    expect(JSON.stringify(view)).not.toContain('abc123');
  });

  it('drop the pending version when edited back to the live one', async () => {
    const { uc, current } = portal(live());
    await uc.updateModel('t', 'm1', { wiringNotes: 'Red to ACC' });
    await uc.updateModel('t', 'm1', { wiringNotes: 'Red to 12V' });
    expect(current().pendingRevision).toBeNull();
  });

  it('refuse identity changes', async () => {
    const { uc } = portal(live());
    await expect(uc.updateModel('t', 'm1', { model: 'FMB130' })).rejects.toThrow('only takes changes');
  });
});

function admin(model: StoredPartnerModel) {
  const repo = { saveModel: vi.fn(async (m: StoredPartnerModel) => { model = m; }) };
  const uc = new AdminDevicePartnersUseCases(...(Array(20).fill(null) as ConstructorParameters<typeof AdminDevicePartnersUseCases>));
  Object.assign(uc, { repo });
  vi.spyOn(uc as never, 'staff').mockResolvedValue({ id: 'a2' } as never);
  vi.spyOn(uc as never, 'foundModel').mockImplementation(async () => model as never);
  vi.spyOn(uc as never, 'auditModel').mockResolvedValue(undefined as never);
  return { uc, current: () => model };
}

const withRevision = () => ({ ...live(), pendingRevision: {
  version: 2, wiringNotes: 'Red to ACC', commands: [], setupSequence: [], smsPasswordEnc: 'enc:x', submittedAt: new Date().toISOString(),
} });

describe('admin review of a new version', () => {
  it('approving makes it live', async () => {
    const { uc, current } = admin(withRevision());
    await uc.approveModel('t', 'm1');
    expect(current()).toMatchObject({ version: 2, wiringNotes: 'Red to ACC', smsPasswordEnc: 'enc:x', pendingRevision: null, status: 'approved', reviewedBy: 'a2' });
  });

  it('rejecting keeps the live version approved', async () => {
    const { uc, current } = admin(withRevision());
    await uc.rejectModel('t', 'm1', 'Wrong wire colour');
    expect(current()).toMatchObject({ version: 1, status: 'approved', pendingRevision: null, revisionRejectionReason: 'Wrong wire colour' });
  });
});

it('the approval alert names a new version', () => {
  const alert = deviceApprovalAlert([{ id: 'm1', manufacturer: 'Teltonika', model: 'FMB920', companyName: 'Acme', newVersion: 2 }]);
  expect(alert.body).toContain('Teltonika FMB920 (new version v2)');
});
