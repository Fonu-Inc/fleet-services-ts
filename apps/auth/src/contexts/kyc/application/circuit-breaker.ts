/** Injected so tests can move time. */
export type Clock = { now(): number };

export const systemClock: Clock = { now: () => Date.now() };

/** Injected so a test can move the retry schedule without sleeping. */
export const KYC_CLOCK = Symbol('KYC_CLOCK');

export const KYC_CIRCUIT_BREAKER = Symbol('KYC_CIRCUIT_BREAKER');

export const BREAKER_FAILURE_THRESHOLD = 5;
export const BREAKER_FAILURE_WINDOW_MS = 60_000;
/** Open for this long, then one trial is let through. */
export const BREAKER_OPEN_MS = 120_000;

export type BreakerState = 'closed' | 'open' | 'half_open';

type Entry = {
  failures: number[];
  openedAt: number | null;
  trialInFlight: boolean;
};

const EMPTY: Entry = { failures: [], openedAt: null, trialInFlight: false };

/** Per pod on purpose: a shared counter would need Redis to be correct under partition. */
export class KycCircuitBreaker {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly clock: Clock = systemClock) {}

  state(provider: string): BreakerState {
    const entry = this.entries.get(provider) ?? EMPTY;
    if (entry.openedAt === null) return 'closed';
    return this.clock.now() - entry.openedAt < BREAKER_OPEN_MS
      ? 'open'
      : 'half_open';
  }

  /** Claims the half-open trial: one call through until it reports. */
  allow(provider: string): boolean {
    const state = this.state(provider);
    if (state === 'closed') return true;
    if (state === 'open') return false;
    const entry = this.entryFor(provider);
    if (entry.trialInFlight) return false;
    entry.trialInFlight = true;
    return true;
  }

  /** Reports the transition worth logging, if any. */
  success(provider: string): 'closed' | null {
    const entry = this.entryFor(provider);
    const wasOpen = entry.openedAt !== null;
    entry.failures = [];
    entry.openedAt = null;
    entry.trialInFlight = false;
    return wasOpen ? 'closed' : null;
  }

  /** Gives back a claimed trial when no call was made, so the next call can be the trial. */
  release(provider: string): void {
    const entry = this.entries.get(provider);
    if (entry) entry.trialInFlight = false;
  }

  /** Counts a failure; reports `opened` on the transition. */
  failure(provider: string): 'opened' | null {
    const entry = this.entryFor(provider);
    const now = this.clock.now();

    // A failed trial reopens immediately; another five failures would keep asking a broken vendor.
    if (this.state(provider) === 'half_open') {
      entry.openedAt = now;
      entry.failures = [];
      entry.trialInFlight = false;
      return 'opened';
    }

    entry.failures = entry.failures.filter(
      (at) => now - at < BREAKER_FAILURE_WINDOW_MS,
    );
    entry.failures.push(now);
    if (entry.failures.length < BREAKER_FAILURE_THRESHOLD) return null;

    entry.openedAt = now;
    entry.failures = [];
    return 'opened';
  }

  private entryFor(provider: string): Entry {
    const existing = this.entries.get(provider);
    if (existing) return existing;
    const created: Entry = { failures: [], openedAt: null, trialInFlight: false };
    this.entries.set(provider, created);
    return created;
  }
}
