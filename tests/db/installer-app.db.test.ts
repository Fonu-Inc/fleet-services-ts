import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevicePartnerRepository } from '@auth/device-partner/infrastructure/device-partner.repository';
import { SqlInstallerPool } from '@auth/device-partner/infrastructure/sql-installer-pool';
import type { StoredInstaller } from '@auth/installation/domain/installer.repository';
import { MikroInstallerRepository } from '@auth/installation/infrastructure/persistence/mikro-installation.repositories';
import { MikroPinRepository } from '../../apps/auth/src/pin.repository';
import { dbEnabled, getConfig, getOrm } from './helper';

describe.skipIf(!dbEnabled)("installer app data (PostgreSQL)", () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const config = { db: getConfig(), persistence: { backend: 'mikro-orm' } } as never;
  const installers = new MikroInstallerRepository(config);
  const partners = new DevicePartnerRepository(config);
  const run = (sql: string, params: unknown[] = []) => orm.em.getConnection().execute(sql, params);

  beforeAll(async () => { orm = await getOrm(); });
  afterAll(async () => { await orm?.close(); });

  async function installer(partnerId: string | null = null): Promise<StoredInstaller> {
    const id = randomUUID();
    await installers.save({
      id, userId: randomUUID(), partnerId, code: `INS-${id.slice(0, 6)}`, firstName: 'Test', lastName: 'Installer', fullName: 'Test Installer',
      email: `${id}@example.test`, phoneNumber: '+2348000000000', team: '', state: 'Lagos', city: 'Ikeja', serviceAreas: ['Lagos'],
      capabilities: ['device_installation'], photoKey: null, notificationPreferences: null, displayPreferences: null,
      availability: 'available', availabilityChangedAt: null, status: 'active', maxActiveJobs: 3, lastActivityAt: null,
      createdAt: new Date(), updatedAt: new Date(),
    });
    return (await installers.findById(id))!;
  }
  const change = (i: StoredInstaller, availability: 'available' | 'unavailable') => ({
    id: randomUUID(), installerId: i.id, availability, changedAt: new Date(), changedBy: { id: i.userId!, name: i.fullName, role: 'INSTALLER' },
  });

  it('starts online, and a save from an older copy never switches it back', async () => {
    const before = await installer();
    expect(before).toMatchObject({ availability: 'available', availabilityChangedAt: null });
    expect(await installers.setAvailability(change(before, 'unavailable'))).toBe(true);
    await installers.save({ ...before, lastActivityAt: new Date() });
    expect(await installers.findById(before.id)).toMatchObject({ availability: 'unavailable', availabilityChangedAt: expect.any(Date) });
    expect((await installers.list({ availability: 'unavailable' }, { page: 1, limit: 100 })).items.map((i) => i.id)).toContain(before.id);
  });

  it('logs one row per real change, even when the same tap arrives several times at once', async () => {
    const i = await installer();
    const results = await Promise.all(Array.from({ length: 5 }, () => installers.setAvailability(change(i, 'unavailable'))));
    expect(results.filter(Boolean)).toHaveLength(1);
    await installers.setAvailability(change(i, 'available'));

    const first = await installers.availabilityHistory(i.id, { page: 1, limit: 1 });
    expect(first).toMatchObject({ total: 2, items: [{ availability: 'available', changedBy: { id: i.userId, name: 'Test Installer', role: 'INSTALLER' } }] });
    expect((await installers.availabilityHistory(i.id, { page: 2, limit: 1 })).items[0]?.availability).toBe('unavailable');
  });

  it("gives automatic assignment the partner's days and hours, and a schedule change keeps the KYC verdict", async () => {
    const partnerId = randomUUID();
    await run(`insert into device_partners (id,company_name,contact_name,email,phone_number,status)
      values (?,'Test partner','Test contact',?,'+2348000000000','active')`, [partnerId, `${partnerId}@example.test`]);
    await run("insert into kyc_records (subject_type,subject_id,status) values ('partner',?,'verified')", [partnerId]);
    const i = await installer(partnerId);
    await run(`insert into kyc_records (subject_type,subject_id,status,fields) values ('installer',?,'verified','{"city":"Ikeja","workingDays":["mon"]}')`, [i.id]);

    await partners.saveInstallerSchedule(i.id, { workingDays: ['sat', 'sun'], timeSlots: ['08:00-10:00'] });

    const [candidate] = await new SqlInstallerPool(partners).eligible([i]);
    expect(candidate?.schedule).toEqual({ workingDays: ['sat', 'sun'], timeSlots: ['08:00-10:00'] });
    expect(await partners.kyc('installer', i.id)).toMatchObject({ status: 'verified', fields: { city: 'Ikeja' } });
  });

  it('counts PIN tries against one sign-in challenge and spends it once', async () => {
    const pins = new MikroPinRepository(config);
    const user = randomUUID();
    expect(await pins.findForLogin(user)).toBeNull();
    expect(await Promise.all([pins.create(user, 'a'), pins.create(user, 'b')]).then((r) => r.filter(Boolean))).toHaveLength(1);
    expect(await pins.create(user, 'c')).toBe(false);

    const { version } = (await pins.findForLogin(user))!;
    const tries = await Promise.all(Array.from({ length: 6 }, () => pins.countLoginAttempt(user, version)));
    expect(tries.sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await Promise.all([pins.spendLogin(user, version), pins.spendLogin(user, version)])).filter(Boolean)).toHaveLength(1);
    expect(await pins.countLoginAttempt(user, version)).toBeNull();
    expect(await pins.countLoginAttempt(user, version + 1)).toBe(1);
  });
});
