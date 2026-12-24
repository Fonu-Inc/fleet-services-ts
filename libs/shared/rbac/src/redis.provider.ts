import { Provider } from "@nestjs/common";
import { AppConfigService } from "@shared/config";
import Redis from "ioredis";

export const REDIS_CLIENT = Symbol("REDIS_CLIENT");

export interface RedisLike {
  set(...args: any[]): Promise<unknown>;
  del(...args: any[]): Promise<unknown>;
  /** Optional so light test doubles can keep implementing only set/del. */
  exists?(...args: any[]): Promise<number>;
}

// Commands fail fast so the idempotency guard falls back to memory instead of hanging.
export const RedisClientProvider: Provider = {
  provide: REDIS_CLIENT,
  inject: [AppConfigService],
  useFactory: (config: AppConfigService): RedisLike | null => {
    const { enabled, host, port, password, tls, keyPrefix } = config.redis;
    if (!enabled) return null;
    return new Redis({
      host,
      port,
      password,
      tls: tls ? {} : undefined,
      keyPrefix,
      lazyConnect: true,
      commandTimeout: 1000,
      maxRetriesPerRequest: 2,
      // Never gives up: Redis restarts whenever its certificate renews.
      retryStrategy: (times) => Math.min(times * 200, 1000),
    });
  },
};
