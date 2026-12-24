import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MikroLivenessSessionRepository } from '@auth/kyc/infrastructure/persistence/mikro-liveness-session.repository';
import type { LivenessStatus } from '@auth/kyc/domain/liveness';
import type { KycStatus, KycSubject } from '@auth/device-partner/domain/kyc';
import { DevicePartnerRepository } from '@auth/device-partner/infrastructure/device-partner.repository';
import { dbEnabled, getConfig, getOrm } from './helper';

/** The admin KYC review's list, with drafts a failed liveness check holds back. */
describe.skipIf(!dbEnabled)('liveness failures on the admin KYC list (PostgreSQL)', () => {
  let orm: Awaited<ReturnType<typeof getOrm>>;
  const config = { db: getConfig(), persistence: { backend: 'mikro-orm' } };
  const repo = new DevicePartnerRepository(config as never);
  const sessions = new MikroLivenessSessionRepository(config as never);
  const tag = `lv-${randomUUID().slice(0, 8)}`;
  const page = { page: 1, limit: 50 };
  let minute = 0;

  beforeAll(async () => { orm = await getOrm(); });
  afterAll(async () => { await orm?.close(); });

  async function partner(status: KycStatus, checks: LivenessStatus[], decidedBy: { kind: 'system' } | null = null) {
    const id = randomUUID();
    await orm.em.getConnection().execute(`insert into device_partners (id,company_name,contact_name,email,phone_number,status)
      values (?,?,'Jane Doe',?,'+2348000000000','active')`, [id, tag, `${id}@example.test`]);
    await repo.saveKyc({
      subjectType: 'partner', subjectId: id, status, fields: {}, documents: {}, submittedAt: status === 'in_progress' ? null : new Date('2026-12-01'),
      verifiedAt: null, decisionReason: null, checks: [], decidedBy, decidedAt: null, updatedAt: new Date(),
    });
    for (const check of checks) await session('partner', id, check);
    return id;
  }

  async function session(subjectType: KycSubject, subjectId: string, status: LivenessStatus) {
    const at = new Date(Date.UTC(2026, 11, 20, 10, minute++));
    await sessions.save({
      id: randomUUID(), subjectType, subjectId, provider: 'dojah', reference: `fpl_${randomUUID()}`, status, livenessScore: 90, matchScore: 30.5,
      reason: status === 'failed' ? 'Face does not match' : null, createdAt: at, updatedAt: at,
    });
  }

  it('lists a failed draft as a failed rejection until a later check passes, and counts it once', async () => {
    const failed = await partner('in_progress', ['failed', 'failed']);
    const retrying = await partner('in_progress', ['failed', 'pending']);
    const recovered = await partner('in_progress', ['failed', 'passed']);
    const unconfirmed = await partner('in_progress', ['failed', 'review']);
    const draft = await partner('in_progress', ['pending']);
    const rejected = await partner('rejected', ['passed'], { kind: 'system' });
    const review = await partner('manual_review', ['failed', 'passed']);

    const all = await repo.kycSubmissions({ q: tag }, page);
    // Newest failure first, then the submitted ones.
    expect(all.items.slice(0, 2).map((i) => i.kyc.subjectId)).toEqual([retrying, failed]);
    expect(all.items.map((i) => i.kyc.subjectId).sort()).toEqual([failed, retrying, rejected, review].sort());
    expect(all.items.map((i) => i.kyc.subjectId)).not.toContain(recovered);
    expect(all.items.map((i) => i.kyc.subjectId)).not.toContain(unconfirmed);
    expect(all.items.map((i) => i.kyc.subjectId)).not.toContain(draft);
    expect(all.items[1]!.livenessFailure).toMatchObject({ reason: 'Face does not match', at: expect.any(Date) });
    expect(all.items.find((i) => i.kyc.subjectId === rejected)!.livenessFailure).toBeNull();
    expect(all.total).toBe(4);
    expect(all.summary).toMatchObject({ total: 4, rejected: 3, failed: 3, manual_review: 1 });

    expect((await repo.kycSubmissions({ q: tag, statuses: ['failed'] }, page)).total).toBe(3);
    expect((await repo.kycSubmissions({ q: tag, statuses: ['rejected'] }, page)).total).toBe(3);
    expect((await repo.kycSubmissions({ q: tag, statuses: ['manual_review'] }, page)).total).toBe(1);
    expect((await repo.kycSubmissions({ q: tag, from: new Date('2026-12-10') }, page)).total).toBe(2);
  });

  it('settles a pending session once, and never one already dropped', async () => {
    const at = new Date();
    const open = { id: randomUUID(), subjectType: 'partner' as const, subjectId: randomUUID(), provider: 'dojah', reference: `fpl_${randomUUID()}`,
      status: 'pending' as LivenessStatus, livenessScore: null, matchScore: null, reason: null, createdAt: at, updatedAt: at };
    await sessions.save(open);
    const pass = { ...open, status: 'passed' as const, livenessScore: 97.25, matchScore: 91 };
    const results = await Promise.all([sessions.settle(pass), sessions.settle({ ...open, status: 'failed' })]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await sessions.save({ ...pass, status: 'abandoned' });
    expect(await sessions.settle(pass)).toBe(false);
    expect((await sessions.findByReference(open.reference))?.status).toBe('abandoned');
  });

  it("never lends one kind's failure to another with the same id", async () => {
    const id = await partner('in_progress', []);
    await session('installer', id, 'failed');
    expect((await repo.kycSubmissions({ q: tag }, page)).items.map((i) => i.kyc.subjectId)).not.toContain(id);
  });
});
