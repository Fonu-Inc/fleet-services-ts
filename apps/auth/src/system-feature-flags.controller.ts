import { Body, Controller, Get, NotFoundException, Param, Inject, Headers, Patch, Query } from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiOperation,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { UserNotFoundError } from './contexts/auth/session';
import { SystemFeatureFlagResponse, SystemFeatureFlagsResponse } from './dto/auth.schema';
import { UpdateSystemFeatureFlagDto } from './dto/update-system-feature-flag.dto';
import { Portals, OnResource } from '@shared/access';
import { ListSystemFeatureFlagsUseCase } from './list-system-feature-flags.use-case';
import { SystemFeatureFlagNotFoundError, UpdateSystemFeatureFlagUseCase } from './update-system-feature-flag.use-case';
import { FEATURE_FLAG_UPDATED_ACTION, FeatureFlagHistoryUseCase } from './feature-flag-history.use-case';
import { on, rethrowAs } from '@shared/errors';
import { userNotFoundRules } from './system.shared';

@ApiTags('System')
@Portals('admin')
@OnResource('admin.settings')
@Controller('system')
export class SystemFeatureFlagsController extends BaseAuthController {
  constructor(
    @Inject(ListSystemFeatureFlagsUseCase) private readonly listSystemFeatureFlagsUseCase: ListSystemFeatureFlagsUseCase,
    @Inject(UpdateSystemFeatureFlagUseCase) private readonly updateSystemFeatureFlagUseCase: UpdateSystemFeatureFlagUseCase,
    @Inject(FeatureFlagHistoryUseCase) private readonly featureFlagHistoryUseCase: FeatureFlagHistoryUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Get('feature-flags')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system feature flags',
    description:
      'Returns platform-scoped feature flags for the system admin surface.',
  })
  @ApiOkResponse({ type: SystemFeatureFlagsResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view system feature flags',
  })
  async listSystemFeatureFlags(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listSystemFeatureFlagsUseCase.execute(accessToken), userNotFoundRules);
  }

  @Get('feature-flags/history')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Feature flag change history', description: 'Who changed which flag, with the values before and after.' })
  @ApiOkResponse({ description: '{ entries: [{ featureKey, actorId, actorEmail, before, after, at }] }' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  async featureFlagHistory(
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(() => this.featureFlagHistoryUseCase.execute(accessToken, limit ? Number.parseInt(limit, 10) || 50 : 50), userNotFoundRules);
  }

  @Patch('feature-flags/:featureKey')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update system feature flag',
    description:
      'Updates a platform-scoped feature flag for the system admin surface.',
  })
  @ApiOkResponse({ type: SystemFeatureFlagResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to update system feature flags',
  })
  @ApiNotFoundResponse({ description: 'Feature flag not found' })
  async updateSystemFeatureFlag(
    @Param('featureKey') featureKey: string,
    @Body(BodyOrDataPipe) payload: UpdateSystemFeatureFlagDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const { before, after, ...result } = await this.updateSystemFeatureFlagUseCase.execute({
        accessToken,
        featureKey,
        isEnabled: payload.isEnabled,
        rolloutPercentage: payload.rolloutPercentage,
        planCodes: payload.planCodes,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: FEATURE_FLAG_UPDATED_ACTION,
        entityType: 'feature_flag',
        entityId: featureKey,
        summary: `Feature flag ${featureKey} updated`,
        metadata: { before, after },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(SystemFeatureFlagNotFoundError, (e) => new NotFoundException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }
}
