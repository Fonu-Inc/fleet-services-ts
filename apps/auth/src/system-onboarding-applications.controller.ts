import {
  BadGatewayException,
  BadRequestException,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ApiErrorResponse, OnboardingFieldErrorBody } from './dto/api-error.dto';
import {
  ApplicationTimelineResponse,
  ReviewApplicationResponse,
  ReviewCountersResponse,
  ReviewDocumentLinkResponse,
  ReviewQueueResponse,
} from './dto/onboarding-review-response.dto';
import { ActivityLogService } from './activity-log.service';
import { actorRules, BaseAuthController } from './base.controller';
import {
  ApplicationDocumentLinkUnavailableError,
  GetOnboardingApplicationDocumentLinkUseCase,
  GetOnboardingApplicationForReviewUseCase,
  GetOnboardingApplicationTimelineUseCase,
  GetOnboardingReviewSummaryUseCase,
  ListOnboardingApplicationsUseCase,
  ONBOARDING_APPLICANT_TYPES,
  type OnboardingApplicantType,
  ONBOARDING_APPLICATION_STATUSES,
} from '@auth/onboarding';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';
import { AdminErrors, NOT_FOUND, runReview } from './system-onboarding-applications.shared';

@ApiTags('System Onboarding Applications')
@ApiBearerAuth()
@Portals('admin')
@OnResource('admin.onboarding_review')
@Controller('system/onboarding/applications')
export class SystemOnboardingApplicationsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(GetOnboardingReviewSummaryUseCase)
    private readonly getOnboardingReviewSummaryUseCase: GetOnboardingReviewSummaryUseCase,
    @Inject(ListOnboardingApplicationsUseCase)
    private readonly listApplications: ListOnboardingApplicationsUseCase,
    @Inject(GetOnboardingApplicationForReviewUseCase)
    private readonly getApplication: GetOnboardingApplicationForReviewUseCase,
    @Inject(GetOnboardingApplicationDocumentLinkUseCase)
    private readonly getDocumentLink: GetOnboardingApplicationDocumentLinkUseCase,
    @Inject(GetOnboardingApplicationTimelineUseCase)
    private readonly getTimeline: GetOnboardingApplicationTimelineUseCase,
  ) {
    super(activityLogService);
  }

  @Get()
  @ApiOperation({
    summary: 'List onboarding applications',
    description:
      'Returns the review queue of landing-page applications, oldest first.',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: [...ONBOARDING_APPLICATION_STATUSES],
    description: 'Without it, every application except drafts. status=draft lists only drafts.',
  })
  @ApiQuery({ name: 'applicantType', required: false, enum: [...ONBOARDING_APPLICANT_TYPES] })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ description: 'Queue returned', type: ReviewQueueResponse })
  @AdminErrors()
  @ApiErrorResponse(400, 'status or applicantType is not one of its values; field names which.', OnboardingFieldErrorBody)
  async list(
    @Headers('authorization') authorization?: string,
    @Query('status') status?: string,
    @Query('applicantType') applicantType?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return runReview(() =>
      this.listApplications.execute(accessToken, {
        status,
        applicantType,
        search,
        page: this.parseNumericQuery(page),
        limit: this.parseNumericQuery(limit),
      }),
    );
  }

  @Get('summary')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'KYC review counters',
    description: 'The four cards above the review queue.',
  })
  @ApiOkResponse({ description: 'Review counters', type: ReviewCountersResponse })
  @ApiQuery({ name: 'excludeApplicantType', required: false, enum: [...ONBOARDING_APPLICANT_TYPES] })
  @ApiQuery({ name: 'dateFrom', required: false, description: 'ISO date or time; on the submission date, else creation' })
  @ApiQuery({ name: 'dateTo', required: false, description: 'ISO date or time, inclusive' })
  @AdminErrors()
  async summary(
    @Headers('authorization') authorization?: string,
    @Query('excludeApplicantType') excludeApplicantType?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (excludeApplicantType && !(ONBOARDING_APPLICANT_TYPES as readonly string[]).includes(excludeApplicantType)) {
      throw new BadRequestException(`excludeApplicantType must be one of: ${ONBOARDING_APPLICANT_TYPES.join(', ')}`);
    }
    const dateOf = (field: string, value?: string) => {
      if (!value) return undefined;
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) throw new BadRequestException(`${field} must be an ISO date`);
      return date;
    };

    return rethrowAs(() => this.getOnboardingReviewSummaryUseCase.execute(accessToken, {
      excludeApplicantType: excludeApplicantType as OnboardingApplicantType | undefined,
      from: dateOf('dateFrom', dateFrom),
      to: dateOf('dateTo', dateTo),
    }), actorRules);
  }

  @Get(':applicationId')
  @ApiOperation({
    summary: 'Get an application for review',
    description:
      'Returns the application with its documents and short-lived download links.',
  })
  @ApiOkResponse({ description: 'Application returned', type: ReviewApplicationResponse })
  @AdminErrors(NOT_FOUND)
  async get(
    @Param('applicationId') applicationId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return runReview(() =>
      this.getApplication.execute(accessToken, applicationId),
    );
  }

  @Get(':applicationId/documents/:documentId/link')
  @ApiOperation({
    summary: 'Get a fresh link for one application document',
    description:
      'Returns a short-lived presigned URL for a single document, so the reviewer only fetches the file they opened.',
  })
  @ApiOkResponse({ description: 'Document link returned', type: ReviewDocumentLinkResponse })
  @AdminErrors(`${NOT_FOUND}, or "Application document not found"`)
  @ApiErrorResponse(502, 'The object store could not create a download link.')
  async documentLink(
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return runReview(async () => {
      return rethrowAs(() => this.getDocumentLink.execute(
        accessToken,
        applicationId,
        documentId,
      ), [on(ApplicationDocumentLinkUnavailableError, (e) => new BadGatewayException(e.message))]);
    });
  }

  @Get(':applicationId/timeline')
  @ApiOperation({
    summary: 'Get an application timeline',
    description:
      'Everything that has happened to this application, oldest first, read from the audit trail.',
  })
  @ApiOkResponse({ description: 'Timeline returned', type: ApplicationTimelineResponse })
  @AdminErrors(NOT_FOUND)
  async timeline(
    @Param('applicationId') applicationId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return runReview(() => this.getTimeline.execute(accessToken, applicationId));
  }
}
