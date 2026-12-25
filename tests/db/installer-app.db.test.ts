import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevicePartnerRepository } from '@auth/device-partner/infrastructure/device-partner.repository';
import { SqlInstallerPool } from '@auth/device-partner/infrastructure/sql-installer-pool';
import type { StoredInstaller } from '@auth/installation/domain/installer.repository';
import { MikroInstallerRepository } from '@auth/installation/infrastructure/persistence/mikro-installation.repositories';
import { MikroPasskeyRepository } from '../../apps/auth/src/passkey.repository';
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
      capabilities: ['device_installation'], photoKey: null, notificationPreferences: null, displayPreferences: null, status: 'active', maxActiveJobs: 3, lastActivityAt: null,
      createdAt: new Date(), updatedAt: new Date(),
    });
    return (await installers.findById(id))!;
  }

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

  it('keeps passkeys to their owner, counts uses forward and spends each ticket once', async () => {
    const passkeys = new MikroPasskeyRepository(config);
    const [owner, other] = [randomUUID(), randomUUID()];
    const passkey = { id: randomUUID(), userId: owner, credentialId: randomUUID(), publicKey: 'pk', signCount: 0, name: 'Chrome on Mac', createdAt: new Date(), lastUsedAt: null };
    expect((await Promise.all([passkeys.add(passkey), passkeys.add({ ...passkey, id: randomUUID() })])).filter(Boolean)).toHaveLength(1);
    const [saved] = await passkeys.listFor(owner);
    expect(await passkeys.findByCredentialId(passkey.credentialId)).toEqual(saved);
    expect(saved).toMatchObject({ userId: owner, signCount: 0, lastUsedAt: null, createdAt: passkey.createdAt });

    const uses = [];
    for (const count of [0, 0, 4_294_967_295, 4_294_967_295, 0]) uses.push(await passkeys.markUsed(saved!.id, count, new Date()));
    expect(uses).toEqual([true, true, true, false, false]);
    expect((await passkeys.listFor(owner))[0]!.lastUsedAt).toBeInstanceOf(Date);

    expect(await passkeys.remove(other, saved!.id)).toBeNull();
    expect(await passkeys.remove(owner, saved!.id)).toMatchObject({ name: 'Chrome on Mac' });
    expect(await passkeys.listFor(owner)).toEqual([]);

    const ticket = (purpose: 'add' | 'password', ms: number, key: string = randomUUID()) => ({ key, purpose, userId: owner, expiresAt: new Date(Date.now() + ms) });
    const live = ticket('add', 60_000);
    await passkeys.saveTicket(live);
    expect(await passkeys.takeTicket(live.key, 'password')).toBeNull();
    expect((await Promise.all([passkeys.takeTicket(live.key, 'add'), passkeys.takeTicket(live.key, 'add')])).filter(Boolean)).toEqual([{ userId: owner }]);

    const recent = ticket('password', 60_000);
    await passkeys.saveTicket(recent);
    await passkeys.saveTicket(recent);
    expect([await passkeys.hasTicket(recent.key, 'password', owner), await passkeys.hasTicket(recent.key, 'password', other)]).toEqual([true, false]);

    const old = ticket('add', -1000);
    await passkeys.saveTicket(old);
    expect(await passkeys.takeTicket(old.key, 'add')).toBeNull();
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
