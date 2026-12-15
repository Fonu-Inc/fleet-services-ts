import { Controller, Get, Headers, Inject, Param, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrorResponse, OnboardingFieldErrorBody } from './dto/api-error.dto';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { Portals } from '@shared/access';
import { OnboardingApplicationRateLimitGuard, OwnerOperatorLivenessUseCases } from '@auth/onboarding';
import { OnboardingActivityInterceptor } from './onboarding-activity.interceptor';
import {
  APPLICATION_TOKEN_HEADER,
  NOT_EDITABLE,
  TokenErrors,
  ApplicationTokenHeader,
  runOnboarding,
  requireApplicationToken,
} from './onboarding-applications.shared';

@ApiTags('Onboarding Applications')
@Portals('public')
@Controller('onboarding/applications')
@UseGuards(OnboardingApplicationRateLimitGuard)
@UseInterceptors(OnboardingActivityInterceptor)
export class OnboardingApplicationLivenessController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(OwnerOperatorLivenessUseCases) private readonly liveness: OwnerOperatorLivenessUseCases,
  ) {
    super(activityLogService);
  }

  @Post(':applicationId/liveness/session')
  @ApiOperation({
    summary: 'Start the owner operator liveness check',
    description:
      'Opens a liveness session with the KYC provider that leads right now and returns what its widget needs: launch.provider is "dojah" (appId, publicKey, widgetId, referenceId) or "qoreid" (token, customerReference, productCode). Call it on every start: after a provider switch the next start gets the new provider. status "passed" with launch null means nothing is left to do.',
  })
  @ApiCreatedResponse({ description: '{ status, message, data: { sessionId, status, provider, launch } }' })
  @ApiErrorResponse(400, 'Not an owner operator ({ field: "liveness" }), or the ID card has not passed its check ({ field: "identification_card" })', OnboardingFieldErrorBody)
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApiErrorResponse(503, 'KYC is unavailable or no liveness provider is configured: { message, code: "kyc_unavailable" }')
  @TokenErrors()
  @ApplicationTokenHeader()
  async open(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() => this.liveness.open(applicationId, token));
  }

  @Get(':applicationId/liveness')
  @ApiOperation({
    summary: 'Liveness result',
    description: 'status is none, pending, passed, failed or abandoned. A pending check is asked of its provider first where the provider can be asked.',
  })
  @ApiOkResponse({ description: '{ status, message, data: { status, provider, reason, livenessScore, matchScore, updatedAt } }' })
  @ApiErrorResponse(400, 'Not an owner operator: { message, field: "liveness" }', OnboardingFieldErrorBody)
  @TokenErrors()
  @ApplicationTokenHeader()
  async status(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() => this.liveness.status(applicationId, token));
  }
}
