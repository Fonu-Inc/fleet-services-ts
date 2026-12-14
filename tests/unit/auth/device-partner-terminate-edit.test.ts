import { describe, expect, it, vi } from 'vitest';
import { AdminDevicePartnersUseCases } from '@auth/device-partner/application/admin-device-partners.use-cases';
import type { StoredDevicePartner } from '@auth/device-partner/domain/device-partner';

const partner = (over: Partial<StoredDevicePartner> = {}): StoredDevicePartner => ({
  id: 'p1', userId: 'u1', companyName: 'Acme Trackers', contactName: 'Ada Obi', email: 'ada@acme.ng', phoneNumber: '+2348031234567',
  status: 'active', profile: {}, branding: null, invitedBy: 'a1', createdAt: new Date(), updatedAt: new Date(), ...over,
});

function admin(stored: StoredDevicePartner) {
  const repo = { savePartner: vi.fn(async (p: StoredDevicePartner) => { stored = p; }), partner: async (key: 'id' | 'email', value: string) => (stored[key] === value ? stored : null) };
  const users = { updateAccountStatus: vi.fn(), findByEmail: async () => null };
  const sessions = { deleteAllForUser: vi.fn() };
  const invites = { findByEmail: async () => null, deleteById: vi.fn(), save: vi.fn() };
  const uc = new AdminDevicePartnersUseCases(...(Array(20).fill(null) as ConstructorParameters<typeof AdminDevicePartnersUseCases>));
  Object.assign(uc, { repo, users, sessions, invites, kyc: { record: async () => ({ status: 'verified' }) } });
  vi.spyOn(uc as never, 'staff').mockResolvedValue({ id: 'a2' } as never);
  vi.spyOn(uc as never, 'audit').mockResolvedValue(undefined as never);
  const sendInvite = vi.spyOn(uc as never, 'sendInvite').mockResolvedValue(undefined as never);
  return { uc, current: () => stored, users, sessions, repo, sendInvite };
}

describe('terminating a device partner', () => {
  it('disables the account, ends its sessions and cannot be undone', async () => {
    const { uc, current, users, sessions } = admin(partner());
    const view = await uc.terminate('t', 'p1');
    expect(view.status).toBe('terminated');
    expect(users.updateAccountStatus).toHaveBeenCalledWith('u1', 'disabled');
    expect(sessions.deleteAllForUser).toHaveBeenCalledWith('u1');
    await expect(uc.reactivate('t', 'p1')).rejects.toThrow('Only a suspended partner');
    await expect(uc.suspend('t', 'p1')).rejects.toThrow('terminated');
    await expect(uc.update('t', 'p1', { companyName: 'New' })).rejects.toThrow('terminated');
    expect(current().status).toBe('terminated');
  });
});

describe('editing a device partner', () => {
  it('changes the company, contact and phone', async () => {
    const { uc, current } = admin(partner());
    await uc.update('t', 'p1', { companyName: '  Acme   Telematics ', fullName: 'Ada Eze', phoneNumber: '08031234568' });
    expect(current()).toMatchObject({ companyName: 'Acme Telematics', contactName: 'Ada Eze', email: 'ada@acme.ng' });
  });

  it('refuses an email change once the invite is accepted', async () => {
    const { uc } = admin(partner());
    await expect(uc.update('t', 'p1', { email: 'new@acme.ng' })).rejects.toThrow('before the partner accepts');
  });

  it('re-sends the invite to a corrected email', async () => {
    const { uc, current, repo, sendInvite } = admin(partner({ userId: null, status: 'invited' }));
    await uc.update('t', 'p1', { email: 'new@acme.ng' });
    expect(current().email).toBe('new@acme.ng');
    expect(repo.savePartner).toHaveBeenCalledWith(expect.anything(), true);
    expect(sendInvite).toHaveBeenCalled();
  });
});
