import { describe, expect, it, vi } from 'vitest';
import { PartnerPortalUseCases } from '@auth/device-partner/application/partner-portal.use-cases';
import type { StoredPartnerModel, StoredRestock } from '@auth/device-partner/domain/device-partner';

const model = (id: string, name: string, status: StoredPartnerModel['status']) =>
  ({ id, partnerId: 'p1', manufacturer: 'Concox', model: name, status }) as unknown as StoredPartnerModel;

const GOOD = ['358657106993442', '490154203237518', '356938035643809', '352099001761481', '353918059471348'];

function portal() {
  const models = [model('m1', 'GT06N', 'approved'), model('m2', 'AT4', 'waiting'), model('m3', 'GT800', 'rejected')];
  let saved: StoredRestock[] = [];
  const repo = {
    models: async () => models,
    existingImeis: async () => new Set([GOOD[2]]),
    stockByModel: async () => [{ model_id: 'm1', available: 4 }],
    insertRestocks: vi.fn(async (rows: StoredRestock[]) => { saved = rows; }),
    restocks: async ({ ids }: { ids: string[] }) => saved.filter((r) => ids.includes(r.id)),
    saveModel: vi.fn(async () => undefined),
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
  `Concox,GT800,${GOOD[0]}`,
  `Concox,GT 06-N,${GOOD[3]}`,
  `,,${GOOD[0]}`,
]);

describe('partner stock CSV', () => {
  it('previews per model and lists every bad row with a code, saving nothing', async () => {
    const { uc, repo } = portal();
    const preview = await uc.previewRestockCsv('t', FILE);
    expect(preview.models).toEqual([{ modelId: 'm1', manufacturer: 'Concox', model: 'GT06N', mode: 'restock', modelStatus: 'approved', count: 2, availableBefore: 4, availableAfter: 6 }]);
    expect(preview.rejected.map((r) => [r.line, r.code])).toEqual([
      [4, 'imei_duplicate'], [5, 'imei_registered'], [6, 'imei_length'], [7, 'imei_check_digit'],
      [8, 'model_not_approved'], [9, 'model_similar'], [10, 'model_missing'],
    ]);
    expect(preview.rejected[5].suggestion).toEqual({ modelId: 'm1', manufacturer: 'Concox', model: 'GT06N' });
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

  it('creates a model it has not seen, waiting for approval, and holds its units until then', async () => {
    const { uc, repo, admin } = portal();
    const file = csv([`Acme,X1,${GOOD[3]}`, `Acme,X1,${GOOD[4]}`, `Concox,AT4,${GOOD[1]}`, `Concox,GT06N,${GOOD[0]}`]);
    const preview = await uc.previewRestockCsv('t', file);
    expect(preview.models).toEqual([
      { modelId: null, manufacturer: 'Acme', model: 'X1', mode: 'new', modelStatus: 'new', count: 2, availableBefore: 0, availableAfter: 0 },
      { modelId: 'm2', manufacturer: 'Concox', model: 'AT4', mode: 'restock', modelStatus: 'waiting', count: 1, availableBefore: 0, availableAfter: 0 },
      { modelId: 'm1', manufacturer: 'Concox', model: 'GT06N', mode: 'restock', modelStatus: 'approved', count: 1, availableBefore: 4, availableAfter: 5 },
    ]);
    const result = await uc.addRestockCsv('t', file, preview.fingerprint);
    expect(result).toMatchObject({ added: 1, waitingApproval: 3, rejectedCount: 0 });
    expect(result.newModels).toEqual([expect.objectContaining({ manufacturer: 'Acme', model: 'X1', status: 'waiting' })]);
    expect(repo.saveModel).toHaveBeenCalledWith(expect.objectContaining({ manufacturer: 'Acme', model: 'X1', status: 'waiting', sampleImei: GOOD[3] }));
    expect(admin.importRestocks.mock.calls[0][0].map((r: StoredRestock) => r.imei)).toEqual([GOOD[0]]);
  });

  it('takes a close name as new once the partner confirms it', async () => {
    const { uc } = portal();
    const file = csv([`Concox,GT06,${GOOD[3]}`]);
    expect((await uc.previewRestockCsv('t', file)).rejected[0]).toMatchObject({ code: 'model_similar', suggestion: { modelId: 'm1' } });
    const confirmed = await uc.previewRestockCsv('t', file, [{ manufacturer: 'concox', model: 'gt06' }]);
    expect(confirmed.models).toEqual([expect.objectContaining({ mode: 'new', manufacturer: 'Concox', model: 'GT06', count: 1 })]);
  });

  it("reads the app template's headings and a new model's details, first value per model", async () => {
    const { uc, repo } = portal();
    const file = { buffer: Buffer.from([
      'IMEI Number,Brand,Model,Type,Heartbeat command,Reporting command,APN command,Server command,Wiring notes',
      `${GOOD[3]},Acme,X1,,HBT,,,,`,
      `${GOOD[4]},Acme,X1,Asset tracker,HBT2,TIMER#30#,"APN,web.gprs.mtnnigeria.net#",SERVER#{server_address}#,"Red: 12V\nBlack: ground"`,
    ].join('\n')) } as never;
    const result = await uc.addRestockCsv('t', file);
    expect(result).toMatchObject({ waitingApproval: 2, rejectedCount: 0 });
    expect(repo.saveModel).toHaveBeenCalledWith(expect.objectContaining({
      manufacturer: 'Acme', model: 'X1', deviceType: 'Asset tracker', wiringNotes: 'Red: 12V\nBlack: ground',
      commands: [
        { name: 'Heartbeat', command: 'HBT', purpose: 'heartbeat' },
        { name: 'Reporting interval', command: 'TIMER#30#', purpose: 'reporting_interval' },
        { name: 'APN', command: 'APN,web.gprs.mtnnigeria.net#', purpose: 'apn' },
        { name: 'Server setup', command: 'SERVER#{server_address}#', purpose: 'server_setup' },
      ],
    }));
  });

  it("refuses every row of a new model whose details are not valid, with the reason", async () => {
    const { uc, repo } = portal();
    const file = { buffer: Buffer.from([
      'imei,manufacturer,model,server command',
      `${GOOD[3]},Acme,X1,"SERVER,1,10.0.0.1,5023,0#"`,
      `${GOOD[4]},Acme,X1,`,
    ].join('\n')) } as never;
    const preview = await uc.previewRestockCsv('t', file);
    expect(preview.rejected.map((r) => [r.line, r.code])).toEqual([[2, 'model_details'], [3, 'model_details']]);
    expect(preview.rejected[0].reason).toContain('typed IP address');
    expect(repo.saveModel).not.toHaveBeenCalled();
  });

  it('keeps an IMEI whose first row was refused', async () => {
    const { uc } = portal();
    const preview = await uc.previewRestockCsv('t', csv([`,,${GOOD[0]}`, `Concox,GT06,${GOOD[1]}`, `Concox,GT06N,${GOOD[0]}`, `Concox,GT06N,${GOOD[1]}`]));
    expect(preview.rejected.map((r) => [r.line, r.code])).toEqual([[2, 'model_missing'], [3, 'model_similar']]);
    expect(preview.accepted).toBe(2);
  });
});
