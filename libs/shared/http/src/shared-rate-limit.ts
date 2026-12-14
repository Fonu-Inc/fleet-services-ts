import { Logger } from "@nestjs/common";
import { attempt, errorMessage } from "@shared/errors";

export interface EvalRedis {
  eval(...args: any[]): Promise<unknown>;
}

// Atomic so a crash between the two commands cannot leave a counter without an expiry.
const COUNT = "local n=redis.call('INCR',KEYS[1]) if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end return n";
const TIMEOUT_MS = 200;
const COOLDOWN_MS = 30_000;

/**
 * A fixed-window counter shared by every replica through Redis; the window matches the token bucket's rate.
 * It only adds a cap: on Redis trouble it lets requests through (the per-pod bucket still applies) and backs off.
 */
export class SharedWindowLimit {
  readonly windowSeconds: number;
  private downUntil = 0;
  private readonly logger = new Logger(SharedWindowLimit.name);

  constructor(
    private readonly redis: EvalRedis,
    private readonly prefix: string,
    private readonly limit: number,
    rps: number,
  ) {
    this.windowSeconds = rps > 0 ? Math.ceil(limit / rps) : 0;
  }

  /** True when `key` has used up this window's allowance. */
  async exceeded(key: string): Promise<boolean> {
    if (!this.windowSeconds || Date.now() < this.downUntil) return false;
    const count = await attempt(() =>
      Promise.race([
        this.redis.eval(COUNT, 1, `${this.prefix}:${key}`, this.windowSeconds),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("redis timeout")), TIMEOUT_MS).unref()),
      ]),
    );
    if (count.ok) return Number(count.value) > this.limit;
    this.downUntil = Date.now() + COOLDOWN_MS;
    this.logger.warn(`shared_rate_limit_unavailable:${errorMessage(count.error)}`);
    return false;
  }
}
