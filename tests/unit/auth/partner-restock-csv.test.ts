import { describe, expect, it, vi } from 'vitest';
import { PartnerPortalUseCases } from '@auth/device-partner/application/partner-portal.use-cases';
import type { StoredPartnerModel, StoredRestock } from '@auth/device-partner/domain/device-partner';

const model = (id: string, name: string, status: StoredPartnerModel['status']) =>
  ({ id, partnerId: 'p1', manufacturer: 'Concox', model: name, status }) as unknown as StoredPartnerModel;

const GOOD = ['358657106993442', '490154203237518', '356938035643809'];

function portal() {
  const models = [model('m1', 'GT06N', 'approved'), model('m2', 'AT4', 'waiting')];
  let saved: StoredRestock[] = [];
  const repo = {
    models: async () => models,
    existingImeis: async () => new Set([GOOD[2]]),
    stockByModel: async () => [{ model_id: 'm1', available: 4 }],
    insertRestocks: vi.fn(async (rows: StoredRestock[]) => { saved = rows; }),
    restocks: async () => saved,
  };
  const admin = { importRestocks: vi.fn(async (rows: StoredRestock[]) => ({ approved: rows.length, rejected: 0 })) };
  const args = Array(18).fill(null) as ConstructorParameters<typeof PartnerPortalUseCases>;
  args[0] = repo as never;
  args[12] = admin as never;
  const uc = new PartnerPortalUseCases(...args);
  vi.spyOn(uc as never, 'caller').mockResolvedValue({ partner: { id: 'p1' }, userId: 'u1' } as never);
  vi.spyOn(uc as never, 'audit').mockResolvedValue(undefined as never);
  return { uc, repo, admin };
}

const csv = (lines: string[]) => ({ buffer: Buffer.from(['manufacturer,model,imei', ...lines].join('\n')) }) as never;

const FILE = csv([
  `Concox,GT06N,${GOOD[0]}`,
  `concox,gt06n,${GOOD[1]}`,
  `Concox,GT06N,${GOOD[0]}`,
  `Concox,GT06N,${GOOD[2]}`,
  'Concox,GT06N,12345',
  'Concox,GT06N,358657106993443',
  `Concox,AT4,${GOOD[0]}`,
  `Acme,X1,${GOOD[0]}`,
  `,,${GOOD[0]}`,
]);

describe('partner stock CSV', () => {
  it('previews per model and lists every bad row with a code, saving nothing', async () => {
    const { uc, repo } = portal();
    const preview = await uc.previewRestockCsv('t', FILE);
    expect(preview.models).toEqual([{ modelId: 'm1', manufacturer: 'Concox', model: 'GT06N', mode: 'restock', count: 2, availableBefore: 4, availableAfter: 6 }]);
    expect(preview.rejected.map((r) => [r.line, r.code])).toEqual([
      [4, 'imei_duplicate'], [5, 'imei_registered'], [6, 'imei_length'], [7, 'imei_check_digit'],
      [8, 'model_not_approved'], [9, 'model_unknown'], [10, 'model_missing'],
    ]);
    expect(preview).toMatchObject({ accepted: 2, rejectedCount: 7, canSave: true });
    expect(repo.insertRestocks).not.toHaveBeenCalled();
  });

  it('saves the good rows and returns the bad ones', async () => {
    const { uc, repo } = portal();
    const { fingerprint } = await uc.previewRestockCsv('t', FILE);
    const result = await uc.addRestockCsv('t', FILE, fingerprint);
    expect(result.added).toBe(2);
    expect(result.rejectedCount).toBe(7);
    expect(repo.insertRestocks.mock.calls[0][0].map((r: StoredRestock) => r.imei)).toEqual([GOOD[0], GOOD[1]]);
  });

  it('refuses a save whose result changed since the preview', async () => {
    const { uc, repo } = portal();
    const { fingerprint } = await uc.previewRestockCsv('t', FILE);
    repo.existingImeis = async () => new Set([GOOD[1], GOOD[2]]);
    await expect(uc.addRestockCsv('t', FILE, fingerprint)).rejects.toThrow('Preview the file again');
    expect(repo.insertRestocks).not.toHaveBeenCalled();
  });

  it('saves nothing when every row is bad', async () => {
    const { uc, admin } = portal();
    const result = await uc.addRestockCsv('t', csv(['Concox,GT06N,12345']));
    expect(result).toMatchObject({ added: 0, rejectedCount: 1 });
    expect(admin.importRestocks).not.toHaveBeenCalled();
  });
});
