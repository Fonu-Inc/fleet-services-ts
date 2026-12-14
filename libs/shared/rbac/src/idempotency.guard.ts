import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AppConfigService } from "@shared/config";
import { attempt, errorMessage, orFallback } from "@shared/errors";
import { UserTokenVerifier } from "@shared/identity";
import { IDEMPOTENCY_KEY } from "./idempotency.decorator";
import { REDIS_CLIENT, type RedisLike } from "./redis.provider";

@Injectable()
export class IdempotencyGuard implements CanActivate {
  // Per-replica fallback used only when Redis is unavailable.
  private readonly seenKeys = new Set<string>();
  private readonly ttlSeconds: number;
  private readonly users: UserTokenVerifier | null;
  private readonly logger = new Logger(IdempotencyGuard.name);

  constructor(
    @Inject(Reflector)
    private readonly reflector: Reflector,
    @Optional()
    @Inject(REDIS_CLIENT)
    private readonly redis: RedisLike | null = null,
    @Optional()
    @Inject(AppConfigService)
    config?: AppConfigService,
  ) {
    this.ttlSeconds = config?.redis.idempotencyTtlSeconds ?? 86_400;
    this.users = config ? new UserTokenVerifier(config.identity.publicKeys, config.identity.legacySecret) : null;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<boolean>(IDEMPOTENCY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!required) return true;

    const request = context.switchToHttp().getRequest();
    const keyHeader = request.headers["idempotency-key"];
    const key = Array.isArray(keyHeader) ? keyHeader[0] : keyHeader;

    // The key is optional; duplicate protection applies only when a client sends one.
    if (!key || typeof key !== "string") return true;

    const fingerprint = `${this.tenantOf(request)}:${request.method}:${request.originalUrl}:${key}`;
    const release = await this.claim(fingerprint);
    // A failed request must not spend the key, or every retry is refused until the TTL ends.
    const response = context.switchToHttp().getResponse();
    response.once("finish", () => {
      if (response.statusCode >= 400) void release();
    });
    return true;
  }

  // Auth has no middleware setting request.user, so the bearer is verified here.
  private tenantOf(request: { user?: { tenantId?: string }; headers: Record<string, unknown> }): string {
    if (request.user) return request.user.tenantId ?? "";
    const [scheme, token] = String(request.headers.authorization ?? "").split(" ");
    if (scheme?.toLowerCase() !== "bearer") return "";
    return this.users?.verify(token)?.tenantId ?? "";
  }

  /** Spends the key for this request; returns how to give it back. */
  private async claim(fingerprint: string): Promise<() => Promise<unknown>> {
    const redis = this.redis;
    if (redis) {
      const redisKey = `idem:${fingerprint}`;
      // SET NX answers null when the key already exists.
      const stored = await attempt(() => redis.set(redisKey, "1", "EX", this.ttlSeconds, "NX"));
      if (stored.ok) {
        if (stored.value === null) throw new ConflictException("Duplicate idempotent request");
        return () =>
          orFallback(() => redis.del(redisKey), undefined, (error) =>
            this.logger.warn(`idempotency_release_failed:${errorMessage(error)}`),
          );
      }
      this.logger.warn(`idempotency_redis_unavailable:${errorMessage(stored.error)}`);
    }

    if (this.seenKeys.has(fingerprint)) {
      throw new ConflictException("Duplicate idempotent request");
    }
    this.seenKeys.add(fingerprint);
    return async () => this.seenKeys.delete(fingerprint);
  }
}
