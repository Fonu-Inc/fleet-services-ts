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

  it('take a purpose per command, inferring it when left out and refusing an unknown one', async () => {
    const { uc, current } = portal(live());
    const view = await uc.updateModel('t', 'm1', { commands: [
      { name: 'Point at server', command: 'SERVER,1,{server_address},{server_port},0#' },
      { name: 'Every 30s', command: 'TIMER,{interval_moving},{interval_parked}#', purpose: 'reporting_interval' },
    ] });
    expect(current().pendingRevision?.commands.map((c) => c.purpose)).toEqual(['server_setup', 'reporting_interval']);
    expect(view.pendingRevision?.missingRequiredPurposes).toEqual(['heartbeat', 'apn']);
    await expect(uc.updateModel('t', 'm1', { commands: [{ name: 'X', command: 'X#', purpose: 'teleport' }] })).rejects.toThrow();
  });

  it('refuse a command that makes the tracker report its location', async () => {
    const { uc, current } = portal(live());
    for (const commands of [[{ name: 'Where', command: 'WHERE#' }], [{ name: 'Where', command: ' where # ', purpose: 'other' }], [{ name: 'X', command: 'X#', purpose: 'location' }]]) {
      await expect(uc.updateModel('t', 'm1', { commands })).rejects.toMatchObject({ name: 'OnboardingValidationError', message: expect.stringContaining("Commands that report the tracker's location are not allowed") });
    }
    expect(current().pendingRevision).toBeNull();
  });

  it('refuse a {password} command while the model has no SMS password', async () => {
    const { uc, current } = portal(live());
    const commands = [{ name: 'Timer', command: 'TIMER,{password},{interval_moving}#', purpose: 'reporting_interval' }];
    await expect(uc.updateModel('t', 'm1', { commands })).rejects.toThrow('This command uses {password} but the model has no SMS password');
    await expect(uc.updateModel('t', 'm1', { commands: [{ name: 'X', command: 'HBT,{SMS_PASSWORD}#' }] })).rejects.toThrow('uses {sms_password}');
    await uc.updateModel('t', 'm1', { commands, smsPassword: '123456' });
    expect(current().pendingRevision?.commands[0]?.command).toBe('TIMER,{password},{interval_moving}#');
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

const REQUIRED = [
  { name: 'Server', command: 'SERVER,1,{server_address},{server_port},0#', purpose: 'server_setup' },
  { name: 'Timer', command: 'TIMER,{interval_moving},{interval_parked}#', purpose: 'reporting_interval' },
  { name: 'Heartbeat', command: 'HBT,{heartbeat_minutes}#', purpose: 'heartbeat' },
  { name: 'APN', command: 'APN,web.gprs.mtnnigeria.net#', purpose: 'apn' },
];

const withRevision = (commands: unknown[] = REQUIRED) => ({ ...live(), pendingRevision: {
  version: 2, wiringNotes: 'Red to ACC', commands, setupSequence: [], smsPasswordEnc: null, submittedAt: new Date().toISOString(),
} } as unknown as StoredPartnerModel);

describe('admin review of a new version', () => {
  it('approving makes it live', async () => {
    const { uc, current } = admin(withRevision());
    await uc.approveModel('t', 'm1');
    expect(current()).toMatchObject({ version: 2, wiringNotes: 'Red to ACC', smsPasswordEnc: null, pendingRevision: null, status: 'approved', reviewedBy: 'a2' });
  });

  it('refuses a version missing a required command purpose, and never asks for an SMS password', async () => {
    const { uc, current } = admin(withRevision([REQUIRED[0]]));
    await expect(uc.approveModel('t', 'm1')).rejects.toThrow('Add commands for: reporting interval, heartbeat, APN');
    expect(current().version).toBe(1);
  });

  it('refuses a version whose commands use {password} with no SMS password set', async () => {
    const { uc } = admin(withRevision([...REQUIRED, { name: 'Reset', command: 'RESET,{password}#', purpose: 'restart' }]));
    await expect(uc.approveModel('t', 'm1')).rejects.toThrow('This command uses {password} but the model has no SMS password');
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

describe('an approved model saved before APN was required', () => {
  it('stays approved and untouched, and only its next version needs the APN command', async () => {
    const before = { ...live(), commands: REQUIRED.slice(0, 3) } as StoredPartnerModel;
    const { uc, current } = admin({ ...before, pendingRevision: withRevision(REQUIRED.slice(0, 3)).pendingRevision });
    await expect(uc.approveModel('t', 'm1')).rejects.toThrow('Add commands for: APN');
    expect(current()).toMatchObject({ status: 'approved', version: 1, commands: REQUIRED.slice(0, 3) });
  });
});
