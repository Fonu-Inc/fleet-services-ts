import { Body, Controller, Get, Headers, Inject, Param, Post, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorBody,
  ApiErrorResponse,
  DuplicateIdentityErrorBody,
  OnboardingFieldErrorBody,
  OnboardingIncompleteErrorBody,
} from './dto/api-error.dto';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { Portals } from '@shared/access';
import {
  ConfirmOnboardingVerificationCodeUseCase,
  GetOnboardingApplicationStatusUseCase,
  OnboardingApplicationRateLimitGuard,
  SendOnboardingVerificationCodeUseCase,
  SubmitOnboardingApplicationUseCase,
} from '@auth/onboarding';
import { VerificationCodeDto } from './dto/onboarding-application.dto';
import {
  OnboardingApplicationResponse,
  OnboardingApplicationStatusResponse,
  SubmittedOnboardingApplicationResponse,
  VerificationCodeSentResponse,
} from './dto/onboarding-application-response.dto';
import { OnboardingActivityInterceptor, RecordsApplicationActivity } from './onboarding-activity.interceptor';
import {
  APPLICATION_TOKEN_HEADER,
  CodeSendLimited,
  NOT_FOUND,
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
export class OnboardingApplicationVerificationController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(SendOnboardingVerificationCodeUseCase)
    private readonly sendCode: SendOnboardingVerificationCodeUseCase,
    @Inject(ConfirmOnboardingVerificationCodeUseCase)
    private readonly confirmCode: ConfirmOnboardingVerificationCodeUseCase,
    @Inject(SubmitOnboardingApplicationUseCase)
    private readonly submitApplication: SubmitOnboardingApplicationUseCase,
    @Inject(GetOnboardingApplicationStatusUseCase)
    private readonly applicationStatus: GetOnboardingApplicationStatusUseCase,
  ) {
    super(activityLogService);
  }

  @Post(':applicationId/verify/email/send')
  @ApiOperation({
    summary: 'Send the email verification code',
    description:
      'Sends a 6 digit code to the business email. Any previous code stops working. Rate limited per application.',
  })
  @ApiCreatedResponse({ description: 'Code sent', type: VerificationCodeSentResponse })
  @TokenErrors(NOT_FOUND, CodeSendLimited)
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApiErrorResponse(503, '"Could not send the email verification code"')
  @ApplicationTokenHeader()
  async sendEmailCode(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.sendCode.execute({
        applicationId,
        applicationToken: token,
        channel: 'email',
      }),
    );
  }

  @Post(':applicationId/verify/email')
  @ApiOperation({
    summary: 'Verify the email code',
    description: 'Confirms the 6 digit code sent to the business email.',
  })
  @ApiBody({ type: VerificationCodeDto })
  @ApiCreatedResponse({ description: 'Email verified', type: OnboardingApplicationResponse })
  @ApiErrorResponse(
    400,
    '"The verification code is incorrect or has expired", or "Too many incorrect attempts, request a new code". Not 6 digits: { message, field: "code" }.',
    ApiErrorBody,
    OnboardingFieldErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('email_verified', 'Business email verified')
  async verifyEmail(
    @Param('applicationId') applicationId: string,
    @Body('code') code?: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.confirmCode.execute({
        applicationId,
        applicationToken: token,
        channel: 'email',
        code,
      }),
    );
  }

  @Post(':applicationId/verify/phone/send')
  @ApiOperation({
    summary: 'Send the phone verification code',
    description:
      'Sends a 6 digit code by SMS to the organization phone number. The platform pays for the message, never the applicant.',
  })
  @ApiCreatedResponse({ description: 'Code sent', type: VerificationCodeSentResponse })
  @TokenErrors(NOT_FOUND, CodeSendLimited)
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApiErrorResponse(503, '"Could not send the sms verification code"')
  @ApplicationTokenHeader()
  async sendPhoneCode(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.sendCode.execute({
        applicationId,
        applicationToken: token,
        channel: 'sms',
      }),
    );
  }

  @Post(':applicationId/verify/phone')
  @ApiOperation({
    summary: 'Verify the phone code',
    description: 'Confirms the 6 digit code sent by SMS.',
  })
  @ApiBody({ type: VerificationCodeDto })
  @ApiCreatedResponse({ description: 'Phone number verified', type: OnboardingApplicationResponse })
  @ApiErrorResponse(
    400,
    '"The verification code is incorrect or has expired", or "Too many incorrect attempts, request a new code". Not 6 digits: { message, field: "code" }.',
    ApiErrorBody,
    OnboardingFieldErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(409, NOT_EDITABLE)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('phone_verified', 'Phone number verified')
  async verifyPhone(
    @Param('applicationId') applicationId: string,
    @Body('code') code?: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.confirmCode.execute({
        applicationId,
        applicationToken: token,
        channel: 'sms',
        code,
      }),
    );
  }

  @Post(':applicationId/submit')
  @ApiOperation({
    summary: 'Submit the application for review',
    description:
      'Locks the application and queues the automated checks, which decide it in the background. Requires: business email and phone verified, an M2M plan chosen, the indemnity agreement signed, at least one vehicle, every document required for the applicant type, a vehicle licence for each vehicle, and one device per vehicle: exactly as many devices as vehicles, unless the customer accepted a disclosed stock shortfall, and never more. The 400 body says which gate failed through deviceAllocationComplete and inventoryShortfallAccepted. The response carries automatedDecision.',
  })
  @ApiCreatedResponse({
    description:
      'Application submitted. data.automatedDecision is in_progress: the checks run after the response and land on the application as approve, reject or manual_review.',
    type: SubmittedOnboardingApplicationResponse,
  })
  @ApiErrorResponse(
    400,
    'Incomplete. message lists every reason; the other keys say which gate failed.',
    OnboardingIncompleteErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(
    409,
    `${NOT_EDITABLE}, or "An organisation with this name already exists.": { message, claimTypes }`,
    ApiErrorBody,
    DuplicateIdentityErrorBody,
  )
  @ApiErrorResponse(403, '{ message, code: "registration_closed" }: Platform Admin has turned off new tenant registration')
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('submitted', 'Application submitted')
  async submit(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.submitApplication.execute(applicationId, token),
    );
  }

  @Get(':applicationId/status')
  @ApiOperation({
    summary: 'Get application progress',
    description:
      'Returns the review timeline shown after submission, plus any decision reason.',
  })
  @ApiOkResponse({
    description: 'Status returned',
    type: OnboardingApplicationStatusResponse,
  })
  @TokenErrors()
  @ApplicationTokenHeader()
  async status(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.applicationStatus.execute(applicationId, token),
    );
  }
}
