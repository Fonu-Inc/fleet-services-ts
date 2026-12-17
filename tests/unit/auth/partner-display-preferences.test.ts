import { describe, expect, it } from 'vitest';
import { Role } from '@shared/rbac';
import { PartnerAccountUseCases } from '@auth/device-partner/application/partner-account.use-cases';

function setup() {
  let partner: any = { id: 'p1', userId: 'u1', status: 'active', profile: {} };
  const repo = {
    partner: async () => partner,
    savePartner: async (p: unknown) => { partner = p; },
  };
  const tokens = { resolveAccessToken: () => ({ id: 'u1', role: Role.DEVICE_PARTNER, email: 'p@x.test' }) };
  const access = { resolve: async () => ({ active: true, portal: 'installer', permissions: ['installer.profile.read', 'installer.profile.manage'] }) };
  const none = {} as never;
  const uc = new PartnerAccountUseCases(repo as never, tokens as never, none, access as never, none, none, none, none, none, none, none, none);
  return { uc, saved: () => partner };
}

describe('partner display preferences', () => {
  it('defaults to Africa/Lagos and English', async () => {
    expect(await setup().uc.displayPreferences('t')).toEqual({ timezone: 'Africa/Lagos', language: 'en' });
  });

  it('saves a change and keeps the other value', async () => {
    const { uc, saved } = setup();
    expect(await uc.updateDisplayPreferences('t', { language: 'yo' })).toEqual({ timezone: 'Africa/Lagos', language: 'yo' });
    expect(saved().profile.displayPreferences).toEqual({ timezone: 'Africa/Lagos', language: 'yo' });
  });

  it('refuses an unknown zone and an empty change', async () => {
    const { uc } = setup();
    await expect(uc.updateDisplayPreferences('t', { timezone: 'Mars/Base' })).rejects.toThrow('IANA');
    await expect(uc.updateDisplayPreferences('t', {})).rejects.toThrow('Nothing to change');
  });
});
