import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '@shared/config';
import { CheckEmailAvailabilityUseCase } from '../../../apps/auth/src/contexts/onboarding/email-availability/check-email-availability.use-case';
import type { EmailBitset } from '../../../apps/auth/src/contexts/onboarding/email-availability/email-bitset';
import { BLOOM_BITS, BLOOM_HASHES, bloomPositions } from '../../../apps/auth/src/contexts/onboarding/email-availability/email-bloom';
import { EmailBloomService } from '../../../apps/auth/src/contexts/onboarding/email-availability/email-bloom.service';
import { OnboardingValidationError } from '../../../apps/auth/src/contexts/onboarding/domain/onboarding-application.validation';

const config = (backend: string) => ({ persistence: { backend } }) as AppConfigService;

/** Stands in for Redis: the bits, and the claim that lets one copy load at a time. */
class FakeBitset implements EmailBitset {
  bits = new Set<number>();
  claimed = false;
  async set(positions: number[]) { for (const position of positions) this.bits.add(position); }
  async read(positions: number[]) { return positions.map((position) => this.bits.has(position)); }
  async claimLoad() { return this.claimed ? false : (this.claimed = true); }
  empty() { this.bits.clear(); this.claimed = false; }
}

function service(emails: string[], backend = 'mikro-orm', bitset: EmailBitset | null = new FakeBitset()) {
  const source = { all: vi.fn(async () => emails) };
  return { bloom: new EmailBloomService(bitset, source, config(backend)), source };
}

const loaded = (bloom: EmailBloomService) => vi.waitFor(async () => expect(await bloom.mightContain('nobody@x.com')).toBe(false));

describe('bloomPositions', () => {
  it('gives the same probes for the same value', () => {
    expect(bloomPositions('a@x.com')).toEqual(bloomPositions('a@x.com'));
    expect(bloomPositions('a@x.com')).toHaveLength(BLOOM_HASHES);
  });

  it('keeps every probe a whole number inside the bitset', () => {
    for (let i = 0; i < 2000; i += 1) {
      for (const position of bloomPositions(`user${i}@example.com`)) {
        expect(Number.isInteger(position) && position >= 0 && position < BLOOM_BITS).toBe(true);
      }
    }
  });
});

describe('EmailBloomService', () => {
  it('answers maybe for a loaded email and no for one it never saw', async () => {
    const { bloom } = service(['taken@x.com']);
    await loaded(bloom);

    expect(await bloom.mightContain('taken@x.com')).toBe(true);
    expect(await bloom.mightContain('free@x.com')).toBe(false);
  });

  it('says maybe until the first load has finished', async () => {
    const { bloom } = service(['taken@x.com']);

    expect(await bloom.mightContain('free@x.com')).toBe(true);
  });

  it('knows an email as soon as it is added, without reading the database again', async () => {
    const { bloom, source } = service([]);
    await loaded(bloom);
    await bloom.add(' New@X.com');

    expect(await bloom.mightContain('new@x.com')).toBe(true);
    expect(source.all).toHaveBeenCalledOnce();
  });

  it('loads once for every copy, and again only after Redis is emptied', async () => {
    const redis = new FakeBitset();
    const first = service(['taken@x.com'], 'mikro-orm', redis);
    const second = service(['taken@x.com'], 'mikro-orm', redis);
    first.bloom.onModuleInit();
    second.bloom.onModuleInit();
    await loaded(first.bloom);
    await loaded(second.bloom);
    expect(first.source.all.mock.calls.length + second.source.all.mock.calls.length).toBe(1);

    redis.empty();
    expect(await first.bloom.mightContain('free@x.com')).toBe(true);
    await loaded(first.bloom);
    expect(await first.bloom.mightContain('taken@x.com')).toBe(true);
  });

  it('reloads after an add was lost, so the email is not called free', async () => {
    const redis = new FakeBitset();
    const { bloom, source } = service([], 'mikro-orm', redis);
    await loaded(bloom);
    vi.spyOn(redis, 'set').mockRejectedValueOnce(new Error('redis down'));
    await bloom.add('new@x.com');
    source.all.mockResolvedValue(['new@x.com']);
    redis.claimed = false;

    expect(await bloom.mightContain('new@x.com')).toBe(true);
    await loaded(bloom);
    expect(await bloom.mightContain('new@x.com')).toBe(true);
  });

  it('says maybe when Redis fails, is absent, or the backend is in memory', async () => {
    const broken = new FakeBitset();
    vi.spyOn(broken, 'read').mockRejectedValue(new Error('redis down'));

    expect(await service([], 'mikro-orm', broken).bloom.mightContain('free@x.com')).toBe(true);
    expect(await service([], 'mikro-orm', null).bloom.mightContain('free@x.com')).toBe(true);
    const inMemory = service(['taken@x.com'], 'in-memory');
    expect(await inMemory.bloom.mightContain('free@x.com')).toBe(true);
    expect(inMemory.source.all).not.toHaveBeenCalled();
  });

  it('keeps a failed load from marking the filter ready', async () => {
    const { bloom, source } = service([]);
    source.all.mockRejectedValue(new Error('db down'));
    await bloom.mightContain('free@x.com');
    await vi.waitFor(() => expect(source.all).toHaveBeenCalled());

    expect(await bloom.mightContain('free@x.com')).toBe(true);
  });
});

describe('CheckEmailAvailabilityUseCase', () => {
  function useCase(opts: { mightContain: boolean; user?: boolean; live?: { id: string } | null }) {
    const users = { findByEmail: vi.fn(async () => (opts.user ? { id: 'u1' } : null)) };
    const applications = { findLiveByBusinessEmail: vi.fn(async () => opts.live ?? null) };
    const bloom = { mightContain: vi.fn(async () => opts.mightContain) };
    const sut = new CheckEmailAvailabilityUseCase(bloom as never, users as never, applications as never);
    return { sut, users, applications };
  }

  it('answers available without touching the database when the filter says no', async () => {
    const { sut, users, applications } = useCase({ mightContain: false });

    expect((await sut.execute('New@X.com')).data).toEqual({ available: true });
    expect(users.findByEmail).not.toHaveBeenCalled();
    expect(applications.findLiveByBusinessEmail).not.toHaveBeenCalled();
  });

  it('confirms a maybe with the database: an existing account is taken', async () => {
    const { sut, users } = useCase({ mightContain: true, user: true });

    expect((await sut.execute('a@x.com')).data).toEqual({ available: false });
    expect(users.findByEmail).toHaveBeenCalledWith('a@x.com', 'tenant');
  });

  it('confirms a maybe with the database: an open application is taken', async () => {
    const { sut } = useCase({ mightContain: true, live: { id: 'app-2' } });

    expect((await sut.execute('a@x.com')).data).toEqual({ available: false });
  });

  it('frees the address for the application that already holds it', async () => {
    const { sut } = useCase({ mightContain: true, live: { id: 'app-1' } });

    expect((await sut.execute('a@x.com', 'app-1')).data).toEqual({ available: true });
  });

  it('asks the database once for a taken address repeated quickly', async () => {
    const { sut, users } = useCase({ mightContain: true, user: true });
    await Promise.all([sut.execute('a@x.com'), sut.execute('a@x.com')]);
    await sut.execute('a@x.com');

    expect(users.findByEmail).toHaveBeenCalledOnce();
  });

  it('calls a false positive available once the database finds nothing', async () => {
    const { sut } = useCase({ mightContain: true });

    expect((await sut.execute('a@x.com')).data).toEqual({ available: true });
  });

  it('refuses an address that is not an email', async () => {
    const { sut } = useCase({ mightContain: false });

    await expect(sut.execute('not-an-email')).rejects.toBeInstanceOf(OnboardingValidationError);
  });
});
