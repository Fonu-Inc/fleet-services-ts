import { beforeEach, describe, expect, it } from 'vitest';
import { InMemoryKycVerificationRepository } from '@auth/kyc/infrastructure/persistence/in-memory-kyc-verification.repository';
import type { NewKycVerification } from '@auth/kyc/domain/verification-repository';

const NOW = new Date('2026-12-08T10:00:00Z');

function request(overrides: Partial<NewKycVerification> = {}): NewKycVerification {
  return {
    id: `verification-${Math.random().toString(36).slice(2)}`,
    idempotencyKey: `key-${Math.random().toString(36).slice(2)}`,
    subjectType: 'onboarding_application',
    subjectId: 'application-1',
    checks: ['identity'],
    organizationName: null,
    contactFullName: 'Ada Obi',
    identificationType: 'nin',
    identificationNumber: '12345678901',
    ...overrides,
  };
}

describe('verification claim and lease', () => {
  let repository: InMemoryKycVerificationRepository;

  beforeEach(() => {
    repository = new InMemoryKycVerificationRepository();
  });

  it('leases a due row to one caller and counts the attempt', async () => {
    const created = await repository.create(request(), NOW);

    const [claimed] = await repository.claimDue(NOW, 10, 30_000);
    expect(claimed.id).toBe(created.id);
    expect(claimed.attempts).toBe(1);
    expect(claimed.leaseUntil).toEqual(new Date(NOW.getTime() + 30_000));

    // A second pod one millisecond later sees the lease and takes nothing.
    expect(await repository.claimDue(new Date(NOW.getTime() + 1), 10, 30_000)).toEqual([]);
  });

  it('recovers a crashed pod\'s row once the lease expires', async () => {
    await repository.create(request(), NOW);
    await repository.claimDue(NOW, 10, 30_000);

    const late = new Date(NOW.getTime() + 30_001);
    const [claimed] = await repository.claimDue(late, 10, 30_000);
    expect(claimed.attempts).toBe(2);
  });

  it('never hands the same row to two competing sweepers', async () => {
    for (let index = 0; index < 4; index += 1) {
      await repository.create(request({ subjectId: `application-${index}` }), NOW);
    }
    const [left, right] = await Promise.all([
      repository.claimDue(NOW, 10, 30_000),
      repository.claimDue(NOW, 10, 30_000),
    ]);

    const ids = [...left, ...right].map((row) => row.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });

  it('waits for next_attempt_at and then claims again', async () => {
    const created = await repository.create(request(), NOW);
    const [claimed] = await repository.claimDue(NOW, 10, 30_000);
    await repository.update(
      created.id,
      { nextAttemptAt: new Date(NOW.getTime() + 60_000), leaseUntil: null },
      NOW,
      claimed.leaseUntil!,
    );

    expect(await repository.claimDue(new Date(NOW.getTime() + 59_000), 10, 30_000)).toEqual([]);
    expect(await repository.claimDue(new Date(NOW.getTime() + 60_000), 10, 30_000)).toHaveLength(1);
  });
});

describe('verification idempotency and delivery', () => {
  let repository: InMemoryKycVerificationRepository;

  beforeEach(() => {
    repository = new InMemoryKycVerificationRepository();
  });

  it('finds a row by its key and by its still-running subject', async () => {
    const created = await repository.create(request({ idempotencyKey: 'kyc-1' }), NOW);

    expect((await repository.findByIdempotencyKey('kyc-1'))?.id).toBe(created.id);
    expect(
      (await repository.findLiveForSubject('onboarding_application', 'application-1'))?.id,
    ).toBe(created.id);

    const [claimed] = await repository.claimDue(NOW, 10, 30_000);
    await repository.saveFinal(created.id, 'passed', NOW, claimed.leaseUntil!);
    expect(
      await repository.findLiveForSubject('onboarding_application', 'application-1'),
    ).toBeNull();
  });

  it('writes a final state once and then delivers once', async () => {
    const created = await repository.create(request(), NOW);
    const [claimed] = await repository.claimDue(NOW, 10, 30_000);
    const lease = claimed.leaseUntil!;

    expect(await repository.saveFinal(created.id, 'passed', NOW, lease)).toBe(true);
    expect(await repository.saveFinal(created.id, 'failed', NOW, lease)).toBe(false);

    // The sweep picks the saved-but-undelivered row up again without a new attempt.
    const [forDelivery] = await repository.claimDue(new Date(NOW.getTime() + 30_001), 10, 30_000);
    expect(forDelivery.id).toBe(created.id);
    expect(forDelivery.attempts).toBe(1);
    expect(forDelivery.deliveryAttempts).toBe(1);

    expect(
      await repository.markDelivered(created.id, NOW, forDelivery.leaseUntil!),
    ).toBe(true);
    expect(await repository.claimDue(NOW, 10, 30_000)).toEqual([]);
  });

  it('refuses a second live verification for a subject, and allows one after a final one', async () => {
    const first = await repository.create(request(), NOW);

    await expect(repository.create(request(), NOW)).rejects.toThrow();

    const [claimed] = await repository.claimDue(NOW, 10, 30_000);
    await repository.saveFinal(first.id, 'needs_review', NOW, claimed.leaseUntil!);
    await expect(repository.create(request(), NOW)).resolves.toMatchObject({
      subjectId: 'application-1',
    });
  });

  it('replaces an unavailable result instead of stacking a second one', async () => {
    const created = await repository.create(request(), NOW);
    const base = {
      verificationId: created.id,
      check: 'identity' as const,
      reference: '12345678901',
      provider: 'qoreid',
      summary: 'No registry could answer this check.',
      failureReason: 'provider_unavailable' as const,
      checkedAt: NOW,
    };

    const [claimed] = await repository.claimDue(NOW, 10, 30_000);
    const lease = claimed.leaseUntil!;
    await repository.saveResults([{ ...base, id: 'one', verdict: 'unavailable' }], lease);
    await repository.saveResults([{ ...base, id: 'two', verdict: 'match', failureReason: null }], lease);

    const results = await repository.resultsFor(created.id);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: 'two', verdict: 'match' });
  });
});
