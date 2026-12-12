import { Inject, Injectable } from '@nestjs/common';
import { ACTIVITY_LOG_REPOSITORY, type ActivityLogRepository } from './activity-log.repository';
import { TOKEN_SERVICE, USER_REPOSITORY } from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { ensureSystemActor } from './system-authz';

export const FEATURE_FLAG_UPDATED_ACTION = 'system.feature_flag.updated';

/** Who changed which flag, from the platform audit log. */
@Injectable()
export class FeatureFlagHistoryUseCase {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY) private readonly userRepository: UserRepository,
    @Inject(ACTIVITY_LOG_REPOSITORY) private readonly activity: ActivityLogRepository,
  ) {}

  async execute(accessToken: string, limit = 50) {
    await ensureSystemActor(accessToken, this.tokenService, this.userRepository);
    const entries = await this.activity.queryAcrossTenants({
      action: FEATURE_FLAG_UPDATED_ACTION,
      limit: Math.min(Math.max(1, limit), 200),
    });
    return {
      status: true,
      message: 'success',
      data: {
        entries: entries.map((entry) => ({
          featureKey: entry.entityId,
          actorId: entry.actorId,
          actorEmail: entry.actorEmail,
          before: (entry.metadata as { before?: unknown }).before ?? null,
          after: (entry.metadata as { after?: unknown }).after ?? entry.metadata,
          at: entry.occurredAt,
        })),
      },
    };
  }
}
