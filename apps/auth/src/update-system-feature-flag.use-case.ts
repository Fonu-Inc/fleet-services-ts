import { Inject, Injectable } from '@nestjs/common';
import {
  TOKEN_SERVICE,
  USER_REPOSITORY,
} from './contexts/auth/session';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import type { UserRepository } from './contexts/auth/session/domain/ports/user-repository.port';
import { FeatureFlagsService } from './feature-flags.service';
import { ensureSystemActor } from './system-authz';
import {
  SYSTEM_FEATURE_FLAG_REPOSITORY,
  type SystemFeatureFlag,
  type SystemFeatureFlagRepository,
} from './system-feature-flag.repository';
import { toFeatureFlagView } from './list-system-feature-flags.use-case';

export class SystemFeatureFlagNotFoundError extends Error {
  constructor() {
    super('Feature flag not found');
  }
}

export type UpdateSystemFeatureFlagCommand = {
  accessToken: string;
  featureKey: string;
  isEnabled?: boolean;
  rolloutPercentage?: number;
  planCodes?: string[] | null;
};

export type FeatureFlagChange = Pick<SystemFeatureFlag, 'isEnabled' | 'rolloutPercentage' | 'planCodes'>;

@Injectable()
export class UpdateSystemFeatureFlagUseCase {
  constructor(
    @Inject(TOKEN_SERVICE)
    private readonly tokenService: TokenService,
    @Inject(USER_REPOSITORY)
    private readonly userRepository: UserRepository,
    @Inject(SYSTEM_FEATURE_FLAG_REPOSITORY)
    private readonly systemFeatureFlagRepository: SystemFeatureFlagRepository,
    @Inject(FeatureFlagsService)
    private readonly flags: FeatureFlagsService,
  ) {}

  async execute(command: UpdateSystemFeatureFlagCommand) {
    await ensureSystemActor(
      command.accessToken,
      this.tokenService,
      this.userRepository,
    );

    const current = await this.systemFeatureFlagRepository.findByFeatureKey(
      command.featureKey,
    );
    if (!current) {
      throw new SystemFeatureFlagNotFoundError();
    }

    const planCodes = command.planCodes === undefined ? current.planCodes : normalisePlanCodes(command.planCodes);
    const updated: SystemFeatureFlag = {
      ...current,
      isEnabled: command.isEnabled ?? current.isEnabled,
      rolloutPercentage:
        command.rolloutPercentage ?? current.rolloutPercentage,
      planCodes,
      updatedAt: new Date(),
    };

    await this.systemFeatureFlagRepository.save(updated);
    this.flags.announceChange();

    return {
      status: true,
      message: 'Feature flag updated successfully',
      data: toFeatureFlagView(updated),
      before: changeOf(current),
      after: changeOf(updated),
    };
  }
}

function normalisePlanCodes(codes: string[] | null): string[] | null {
  const unique = [...new Set((codes ?? []).map((code) => code.trim()).filter(Boolean))];
  return unique.length ? unique : null;
}

function changeOf(flag: SystemFeatureFlag): FeatureFlagChange {
  return { isEnabled: flag.isEnabled, rolloutPercentage: flag.rolloutPercentage, planCodes: flag.planCodes };
}
