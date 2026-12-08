import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '@shared/config';
import type { KycVerifications } from '@auth/kyc/application/kyc-verifications';
import type { NewKycVerification } from '@auth/kyc/domain/verification-repository';
import { InMemoryKycVerificationRepository } from '@auth/kyc/infrastructure/persistence/in-memory-kyc-verification.repository';
import { KycVerificationSweep } from '@auth/kyc/infrastructure/sweep/kyc-verification.sweep';

const NOW = new Date('2026-12-08T10:00:00Z');

function request(overrides: Partial<NewKycVerification> = {}): NewKycVerification {
  return {
    id: `verification-${Math.random().toString(36).slice(2)}`,
    idempotencyKey: `key-${Math.random().toString(36).slice(2)}`,
    subjectType: 'onboarding_application',
    subjectId: 'application-1',
    checks: ['identity'],
    contactFullName: 'Ada Obi',
    identificationType: 'nin',
    identificationNumber: '12345678901',
    ...overrides,
  };
}

function config(overrides: { batchSize?: number; backend?: string; leaseMs?: number } = {}): AppConfigService {
  return {
    persistence: { backend: overrides.backend ?? 'mikro-orm' },
    kyc: {
      sweep: {
        intervalMs: 30_000,
        firstDelayMs: 0,
        batchSize: overrides.batchSize ?? 25,
        leaseMs: overrides.leaseMs ?? 30_000,
      },
    },
  } as unknown as AppConfigService;
}

describe('verification sweep', () => {
  let repository: InMemoryKycVerificationRepository;
  let run: ReturnType<typeof vi.fn>;
  let nowMs: number;
  const clock = { now: () => nowMs };

  beforeEach(() => {
    repository = new InMemoryKycVerificationRepository();
    run = vi.fn().mockResolvedValue(undefined);
    nowMs = NOW.getTime();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function sweep(overrides: { batchSize?: number; backend?: string; leaseMs?: number } = {}) {
    return new KycVerificationSweep(
      config(overrides),
      repository,
      { run } as unknown as KycVerifications,
      clock,
    );
  }

  it('claims a due row and runs it', async () => {
    const created = await repository.create(request(), NOW);

    const summary = await sweep().tick(NOW);

    expect(summary).toEqual({ claimed: 1, released: 0 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toMatchObject({ id: created.id, attempts: 1 });
  });

  it('leaves a row leased by another pod alone', async () => {
    await repository.create(request(), NOW);
    await repository.claimDue(NOW, 10, 30_000);

    const summary = await sweep().tick(new Date(NOW.getTime() + 1_000));

    expect(summary).toEqual({ claimed: 0, released: 0 });
    expect(run).not.toHaveBeenCalled();
  });

  it('waits for the retry delay before claiming again', async () => {
    const created = await repository.create(request(), NOW);
    const [claimed] = await repository.claimDue(NOW, 10, 30_000);
    await repository.update(
      created.id,
      { state: 'waiting_to_retry', nextAttemptAt: new Date(NOW.getTime() + 60_000) },
      NOW,
      claimed.leaseUntil!,
    );

    expect((await sweep().tick(NOW)).claimed).toBe(0);
    expect(
      (await sweep().tick(new Date(NOW.getTime() + 60_000))).claimed,
    ).toBe(1);
  });

  it('takes at most a batch and leaves the rest for the next tick', async () => {
    for (let index = 0; index < 3; index += 1) {
      await repository.create(request({ subjectId: `application-${index}` }), NOW);
    }

    expect((await sweep({ batchSize: 2 }).tick(NOW)).claimed).toBe(2);
    expect((await sweep({ batchSize: 2 }).tick(NOW)).claimed).toBe(1);
  });

  it('releases the row when the engine throws so the next tick retries it', async () => {
    const created = await repository.create(request(), NOW);
    run.mockRejectedValue(new Error('provider blew up'));

    const summary = await sweep().tick(NOW);

    expect(summary).toEqual({ claimed: 1, released: 1 });
    expect(await repository.findById(created.id)).toMatchObject({
      leaseUntil: null,
      nextAttemptAt: new Date(NOW.getTime() + 30_000),
    });
  });

  it('leases each row when it starts, not when the batch was claimed', async () => {
    for (let index = 0; index < 2; index += 1) {
      await repository.create(request({ subjectId: `application-${index}` }), NOW);
    }

    const remaining: number[] = [];
    run.mockImplementation(async (row: { leaseUntil: Date }) => {
      // A slow attempt, so the second row starts well after the batch was claimed.
      remaining.push(row.leaseUntil.getTime() - nowMs);
      nowMs += 100_000;
    });

    expect((await sweep({ batchSize: 2 }).tick(NOW)).claimed).toBe(2);
    expect(remaining).toEqual([30_000, 30_000]);
  });

  it('does not start a timer without a database to claim rows in', () => {
    vi.useFakeTimers();
    sweep({ backend: 'in-memory' }).onApplicationBootstrap();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts from the bootstrap and stops on shutdown', async () => {
    vi.useFakeTimers();
    await repository.create(request(), NOW);
    const worker = sweep();
    worker.onApplicationBootstrap();
    // The first tick and the interval that follows it.
    expect(vi.getTimerCount()).toBe(2);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalled();

    worker.onApplicationShutdown();
    expect(vi.getTimerCount()).toBe(0);
  });
});
