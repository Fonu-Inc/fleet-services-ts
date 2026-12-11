import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevicePartnerRepository } from '@auth/device-partner/infrastructure/device-partner.repository';
import type { StoredKyc } from '@auth/device-partner/domain/kyc';
import { dbEnabled, getConfig, getOrm } from './helper';

/** The SQL the KYC listener and sweep rely on, run against a real database. */
describe.skipIf(!dbEnabled)('device partner KYC verdicts (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const config = { db: getConfig(), persistence: { backend: 'mikro-orm' } };
  const repo = new DevicePartnerRepository(config as never);
  const MINUTE = 60_000;

  beforeAll(async () => { orm = await getOrm(); });
  afterAll(async () => { await orm?.close(); });

  async function saved(status: StoredKyc['status'], updatedAt = new Date()): Promise<StoredKyc> {
    const record: StoredKyc = {
      subjectType: 'installer', subjectId: randomUUID(), status, fields: { idNumber: 'A1234567' }, documents: {},
      submittedAt: updatedAt, verifiedAt: null, decisionReason: null, checks: [], decidedBy: null, decidedAt: null, updatedAt,
    };
    await repo.saveKyc(record);
    return record;
  }

  it('writes a verdict once, and only while the record is verifying', async () => {
    const r = await saved('verifying');

    const checks = [{ check: 'identity', label: 'ID', verdict: 'match' }];

    expect(await repo.settleKyc('installer', r.subjectId, { status: 'verified', reason: null, checks }, new Date(), r.updatedAt)).toBe(true);
    expect(await repo.settleKyc('installer', r.subjectId, { status: 'rejected', reason: 'late' }, new Date(), r.updatedAt)).toBe(false);
    expect(await repo.kyc('installer', r.subjectId)).toMatchObject({
      status: 'verified', decisionReason: null, verifiedAt: expect.any(Date),
      checks, decidedBy: { kind: 'system' }, decidedAt: expect.any(Date),
    });
  });

  it('records a review without a decider: a person still has to decide', async () => {
    const r = await saved('verifying');
    const checks = [{ check: 'identity', label: 'ID', verdict: 'unavailable' }];

    await repo.settleKyc('installer', r.subjectId, { status: 'manual_review', reason: 'later', checks }, new Date(), r.updatedAt);

    expect(await repo.kyc('installer', r.subjectId)).toMatchObject({
      status: 'manual_review', checks, decidedBy: null, decidedAt: null, verifiedAt: null,
    });
  });

  it("never overwrites an admin's decision", async () => {
    const r = await saved('rejected');

    expect(await repo.settleKyc('installer', r.subjectId, { status: 'verified', reason: null }, new Date(), r.updatedAt)).toBe(false);
    expect((await repo.kyc('installer', r.subjectId)).status).toBe('rejected');
  });

  it('refuses a verdict over a record edited after it was read', async () => {
    const r = await saved('verifying', new Date(Date.now() - MINUTE));

    await repo.saveKycFields('installer', r.subjectId, { idNumber: 'B7654321' }, new Date());

    expect(await repo.settleKyc('installer', r.subjectId, { status: 'verified', reason: null }, new Date(), r.updatedAt)).toBe(false);
    expect((await repo.kyc('installer', r.subjectId)).status).toBe('verifying');
  });

  it('matches the time it read even when an upload wrote it with now()', async () => {
    const r = await saved('verifying');
    await repo.saveKycDocument('installer', r.subjectId, 'id_copy', {
      key: 'k', fileName: 'id.jpg', mimeType: 'image/jpeg', size: 1, uploadedAt: new Date().toISOString(),
    });
    const read = await repo.kyc('installer', r.subjectId);

    expect(await repo.settleKyc('installer', r.subjectId, { status: 'verified', reason: null }, new Date(), read.updatedAt)).toBe(true);
  });

  it('saves fields without touching the status', async () => {
    const r = await saved('verified');

    await repo.saveKycFields('installer', r.subjectId, { idNumber: 'B7654321' }, new Date());

    expect(await repo.kyc('installer', r.subjectId)).toMatchObject({ status: 'verified', fields: { idNumber: 'B7654321' } });
  });

  it('lists only records still verifying from before the grace period', async () => {
    const old = await saved('verifying', new Date(Date.now() - 10 * MINUTE));
    const fresh = await saved('verifying');
    const decided = await saved('verified', new Date(Date.now() - 10 * MINUTE));

    const ids = (await repo.kycAwaitingVerification(new Date(Date.now() - MINUTE), 1000)).map((k) => k.subjectId);

    expect(ids).toContain(old.subjectId);
    expect(ids).not.toContain(fresh.subjectId);
    expect(ids).not.toContain(decided.subjectId);
  });
});
