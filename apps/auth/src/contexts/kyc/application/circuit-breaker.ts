/** Where the breaker reads the time. Tests pass a clock they can move. */
export type Clock = { now(): number };

export const systemClock: Clock = { now: () => Date.now() };

/** Failures that fit inside this window, counted together, open the breaker. */
export const BREAKER_FAILURE_THRESHOLD = 5;
export const BREAKER_FAILURE_WINDOW_MS = 60_000;
/** How long it stays open before one trial call is let through. */
export const BREAKER_OPEN_MS = 120_000;

export type BreakerState = 'closed' | 'open' | 'half_open';

type Entry = {
  /** Times of the failures still inside the window. */
  failures: number[];
  openedAt: number | null;
  /** Set while the one half-open trial is outstanding. */
  trialInFlight: boolean;
};

const EMPTY: Entry = { failures: [], openedAt: null, trialInFlight: false };

/**
 * One breaker per provider, in memory.
 *
 * State is per pod on purpose: a shared counter would need Redis to be correct
 * under partition, and a pod that has just seen five timeouts is the one that
 * should stop asking. The cost is that a rolling restart starts every breaker
 * closed, which only delays the same decision by one failure.
 */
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

  /**
   * Whether this provider may be called now, and which is also how the trial
   * is claimed: a half-open breaker lets exactly one call through until the
   * caller reports what happened.
   */
  allow(provider: string): boolean {
    const state = this.state(provider);
    if (state === 'closed') return true;
    if (state === 'open') return false;
    const entry = this.entryFor(provider);
    if (entry.trialInFlight) return false;
    entry.trialInFlight = true;
    return true;
  }

  /** A call was answered. Reports the transition worth logging, if any. */
  success(provider: string): 'closed' | null {
    const entry = this.entryFor(provider);
    const wasOpen = entry.openedAt !== null;
    entry.failures = [];
    entry.openedAt = null;
    entry.trialInFlight = false;
    return wasOpen ? 'closed' : null;
  }

  /** A call failed in a way worth counting. Reports `opened` on the transition. */
  failure(provider: string): 'opened' | null {
    const entry = this.entryFor(provider);
    const now = this.clock.now();

    // A failed trial reopens immediately: the provider has not recovered, and
    // waiting for another five failures would keep asking a broken vendor.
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
