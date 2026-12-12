import { rethrowDuplicateIdentity } from './organization-name-conflict';
import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UnauthorizedException,
  applyDecorators,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorResponse, OnboardingFieldErrorBody } from './dto/api-error.dto';
import {
  ApplicationTimelineResponse,
  ApprovedApplicationResponse,
  ChangesRequestedResponse,
  DocumentDecisionResponse,
  ChangesLinkResentResponse,
  PaymentLinkResentResponse,
  PaymentRefundedResponse,
  PaymentReviewedResponse,
  ProvisionedResponse,
  RejectedApplicationResponse,
  ReviewApplicationResponse,
  ReviewCountersResponse,
  ReviewDocumentLinkResponse,
  ReviewQueueResponse,
  SetupLinkResentResponse,
} from './dto/onboarding-review-response.dto';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController, rethrowActorError } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import {
  ApplicationDocumentNotFoundError,
  ApplicationDocumentsIncompleteError,
  ApplicationDocumentLinkUnavailableError,
  ApplicationNotFoundError,
  ApplicationNotProvisionableError,
  ApplicationNotUnderReviewError,
  ApproveOnboardingApplicationUseCase,
  BusinessEmailInUseError,
  CompleteProvisioningUseCase,
  DecisionReasonRequiredError,
  GetOnboardingApplicationDocumentLinkUseCase,
  GetOnboardingApplicationForReviewUseCase,
  GetOnboardingApplicationTimelineUseCase,
  GetOnboardingReviewSummaryUseCase,
  ListOnboardingApplicationsUseCase,
  OnboardingValidationError,
  ONBOARDING_APPLICANT_TYPES,
  type OnboardingApplicantType,
  ChangesLinkNotResendableError,
  ChangesLinkResentTooSoonError,
  PaymentLinkNotResendableError,
  ResendChangesRequestedLinkUseCase,
  PaymentLinkResentTooSoonError,
  PaymentNotInMismatchError,
  PaymentNotRefundableError,
  ProvisioningReasonRequiredError,
  RefundInProgressError,
  RefundOnboardingPaymentUseCase,
  RefundRefusedError,
  RefundStateConflictError,
  ONBOARDING_APPLICATION_STATUSES,
  RejectOnboardingApplicationUseCase,
  RequestOnboardingApplicationChangesUseCase,
  ResendOnboardingSetupLinkUseCase,
  ResendPaymentLinkUseCase,
  ReviewOnboardingApplicationDocumentUseCase,
  ReviewOnboardingPaymentMismatchUseCase,
  SetupLinkNotResendableError,
} from '@auth/onboarding';
import { Portals, OnResource } from '@shared/access';

const REFUSED_AS_NOT_FOUND =
  'Under PORTAL_ENFORCEMENT or PERMISSION_ENFORCEMENT=enforce, a refused caller gets "Cannot <METHOD> <path>" here instead of a 403.';

const AdminErrors = (notFound?: string) =>
  applyDecorators(
    ApiErrorResponse(
      401,
      '"Missing authorization" without a bearer token, "Invalid or expired access token" for a bad one, "User not found" when the signed-in admin no longer exists. Under PORTAL_ENFORCEMENT=enforce the guard answers first with "missing or invalid authorization".',
    ),
    ApiErrorResponse(
      403,
      'Not a platform admin: "You are not permitted to access this resource", or "This account has been disabled".',
    ),
    ApiErrorResponse(404, notFound ? `${notFound}. ${REFUSED_AS_NOT_FOUND}` : REFUSED_AS_NOT_FOUND),
  );

const NOT_FOUND = '"Application not found"';
const NOT_REVIEWABLE = 'Not submitted or under review: "An application in <status> state cannot be reviewed"';
const REASON_REQUIRED = 'Missing or blank reason: "A reason is required"';

const ReasonBody = () =>
  ApiBody({
    required: false,
    schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', example: 'The CAC certificate is unreadable' },
        section: {
          type: 'string',
          enum: ['business_details', 'fleet_requirements', 'submitted_documents'],
          example: 'submitted_documents',
        },
      },
      description: 'May also be sent wrapped as { data: { reason } }.',
    },
  });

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
    @Inject(ReviewOnboardingApplicationDocumentUseCase)
    private readonly reviewDocument: ReviewOnboardingApplicationDocumentUseCase,
    @Inject(ApproveOnboardingApplicationUseCase)
    private readonly approveApplication: ApproveOnboardingApplicationUseCase,
    @Inject(RejectOnboardingApplicationUseCase)
    private readonly rejectApplication: RejectOnboardingApplicationUseCase,
    @Inject(RequestOnboardingApplicationChangesUseCase)
    private readonly requestChanges: RequestOnboardingApplicationChangesUseCase,
    @Inject(ResendOnboardingSetupLinkUseCase)
    private readonly resendSetupLink: ResendOnboardingSetupLinkUseCase,
    @Inject(ResendPaymentLinkUseCase)
    private readonly resendPaymentLink: ResendPaymentLinkUseCase,
    @Inject(ResendChangesRequestedLinkUseCase)
    private readonly resendChangesLink: ResendChangesRequestedLinkUseCase,
    @Inject(CompleteProvisioningUseCase)
    private readonly completeProvisioning: CompleteProvisioningUseCase,
    @Inject(ReviewOnboardingPaymentMismatchUseCase)
    private readonly reviewPayment: ReviewOnboardingPaymentMismatchUseCase,
    @Inject(RefundOnboardingPaymentUseCase)
    private readonly refundPayment: RefundOnboardingPaymentUseCase,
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
    return this.run(() =>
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
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    if (excludeApplicantType && !(ONBOARDING_APPLICANT_TYPES as readonly string[]).includes(excludeApplicantType)) {
      throw new BadRequestException(`excludeApplicantType must be one of: ${ONBOARDING_APPLICANT_TYPES.join(', ')}`);
    }
    const dateOf = (field: string, value?: string) => {
      if (!value) return undefined;
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) throw new BadRequestException(`${field} must be an ISO date`);
      return date;
    };

    try {
      return await this.getOnboardingReviewSummaryUseCase.execute(accessToken, {
        excludeApplicantType: excludeApplicantType as OnboardingApplicantType | undefined,
        from: dateOf('dateFrom', dateFrom),
        to: dateOf('dateTo', dateTo),
      });
    } catch (error) {
      rethrowActorError(error);
      throw error;
    }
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
    return this.run(() =>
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
    return this.run(async () => {
      try {
        return await this.getDocumentLink.execute(
          accessToken,
          applicationId,
          documentId,
        );
      } catch (error) {
        if (error instanceof ApplicationDocumentLinkUnavailableError) {
          throw new BadGatewayException(error.message);
        }
        throw error;
      }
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
    return this.run(() => this.getTimeline.execute(accessToken, applicationId));
  }

  @Patch(':applicationId/documents/:documentId/approve')
  @ApiOperation({ summary: 'Approve one document' })
  @ApiOkResponse({ description: 'Document approved. message is "Document approved".', type: DocumentDecisionResponse })
  @AdminErrors(`${NOT_FOUND}, or "Application document not found"`)
  @ApiErrorResponse(409, NOT_REVIEWABLE)
  async approveDocument(
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.reviewDocument.execute({
        accessToken,
        applicationId,
        documentId,
        decision: 'approved',
      });
      await this.recordDecision(accessToken, applicationId, 'document.approved');
      return result;
    });
  }

  @Patch(':applicationId/documents/:documentId/reject')
  @ApiOperation({
    summary: 'Reject one document',
    description:
      'Marks a single document rejected with a reason. Use "request changes" to send the application back to the applicant.',
  })
  @ReasonBody()
  @ApiOkResponse({ description: 'Document rejected. message is "Document rejected".', type: DocumentDecisionResponse })
  @ApiErrorResponse(400, REASON_REQUIRED)
  @AdminErrors(`${NOT_FOUND}, or "Application document not found"`)
  @ApiErrorResponse(409, NOT_REVIEWABLE)
  async rejectDocument(
    @Param('applicationId') applicationId: string,
    @Param('documentId') documentId: string,
    @Body(BodyOrDataPipe) payload: { reason?: string; section?: string },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.reviewDocument.execute({
        accessToken,
        applicationId,
        documentId,
        decision: 'rejected',
        reason: payload?.reason,
      });
      await this.recordDecision(accessToken, applicationId, 'document.rejected');
      return result;
    });
  }

  @Post(':applicationId/approve')
  @ApiOperation({
    summary: 'Approve an application',
    description:
      'Creates the tenant, transfers document ownership and emails the account setup link. Refused while any document is rejected or missing.',
  })
  @ApiCreatedResponse({ description: 'Application approved', type: ApprovedApplicationResponse })
  @ApiErrorResponse(
    400,
    '"<n> required document(s) are missing", or "Some documents are rejected. Request changes instead of approving."',
  )
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(
    409,
    `${NOT_REVIEWABLE}, or the email was taken meanwhile: "An account or application already exists for this email"`,
  )
  async approve(
    @Param('applicationId') applicationId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.approveApplication.execute({
        accessToken,
        applicationId,
      });
      await this.recordDecision(accessToken, applicationId, 'application.approved');
      return result;
    });
  }

  @Post(':applicationId/reject')
  @ApiOperation({
    summary: 'Reject an application',
    description:
      'Terminal decision. No tenant is created and the applicant is emailed the reason.',
  })
  @ReasonBody()
  @ApiCreatedResponse({ description: 'Application rejected', type: RejectedApplicationResponse })
  @ApiErrorResponse(400, REASON_REQUIRED)
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(409, NOT_REVIEWABLE)
  async reject(
    @Param('applicationId') applicationId: string,
    @Body(BodyOrDataPipe) payload: { reason?: string },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.rejectApplication.execute({
        accessToken,
        applicationId,
        reason: payload?.reason,
      });
      await this.recordDecision(accessToken, applicationId, 'application.rejected');
      return result;
    });
  }

  @Post(':applicationId/request-changes')
  @ApiOperation({
    summary: 'Send an application back for correction',
    description:
      'Returns the application to the applicant with a reason and a fresh resume link. Not terminal.',
  })
  @ReasonBody()
  @ApiCreatedResponse({ description: 'Changes requested', type: ChangesRequestedResponse })
  @ApiErrorResponse(400, REASON_REQUIRED)
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(409, NOT_REVIEWABLE)
  async changes(
    @Param('applicationId') applicationId: string,
    @Body(BodyOrDataPipe) payload: { reason?: string; section?: string },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.requestChanges.execute({
        accessToken,
        applicationId,
        reason: payload?.reason,
        section: payload?.section,
      });
      await this.recordDecision(
        accessToken,
        applicationId,
        'application.changes_requested',
        { section: payload?.section ?? 'submitted_documents' },
      );
      return result;
    });
  }

  @Post(':applicationId/setup-link/resend')
  @ApiOperation({
    summary: 'Resend the account setup link',
    description:
      'Issues a new setup link for an approved application and invalidates the previous one. Refused once the account exists.',
  })
  @ApiCreatedResponse({
    description:
      'Setup link issued. A failed send is still a 201: message is "The setup link could not be delivered" and data.setupLinkStatus is failed.',
    type: SetupLinkResentResponse,
  })
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(
    409,
    '"Only an approved application has a setup link", or "This account has already been set up. Use password reset instead."',
  )
  async resend(
    @Param('applicationId') applicationId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.resendSetupLink.execute({
        accessToken,
        applicationId,
      });
      await this.recordDecision(
        accessToken,
        applicationId,
        'application.setup_link_resent',
      );
      return result;
    });
  }

  @Post(':applicationId/changes-link/resend')
  @ApiOperation({
    summary: 'Resend the changes-requested link',
    description:
      'Emails the applicant a new link to correct the application and replaces the previous one once the email is accepted. Only for an application at changes_requested. Limited to one send every two minutes.',
  })
  @ApiCreatedResponse({
    description:
      'A failed send is still a 201: message is "The link could not be delivered", data.delivered is false and the previous link keeps working.',
    type: ChangesLinkResentResponse,
  })
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(409, '"Only an application waiting for the applicant to make changes has a link to resend"')
  @ApiErrorResponse(429, '"A link was sent a moment ago. Wait two minutes before sending another."')
  async resendChanges(
    @Param('applicationId') applicationId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.resendChangesLink.execute({ accessToken, applicationId });
      await this.recordDecision(accessToken, applicationId, 'changes_link_resent', {
        delivered: result.data.delivered,
      });
      return result;
    });
  }

  @Post(':applicationId/payment-link/resend')
  @ApiOperation({
    summary: 'Resend the payment link',
    description:
      'Emails the applicant a new link to pay and replaces the previous one once the email is accepted. Only for an approved application at the payment stage. Limited to one send every two minutes.',
  })
  @ApiCreatedResponse({
    description:
      'A failed send is still a 201: message is "The payment link could not be delivered", data.delivered is false and the previous link keeps working.',
    type: PaymentLinkResentResponse,
  })
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(409, '"Only an approved application waiting for payment has a payment link"')
  @ApiErrorResponse(429, '"A payment link was sent a moment ago. Wait two minutes before sending another."')
  async resendPayment(
    @Param('applicationId') applicationId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.resendPaymentLink.execute({ accessToken, applicationId });
      await this.recordDecision(accessToken, applicationId, 'payment_link_resent', {
        delivered: result.data.delivered,
      });
      return result;
    });
  }

  @Post(':applicationId/provisioned')
  @ApiOperation({
    summary: 'Open payment for an application waiting on devices',
    description:
      'Moves an approved application from provisioning to payment. Needs no reason when device stock covers the order; otherwise a reason is required and is kept in the activity log.',
  })
  @ApiBody({
    required: false,
    schema: {
      type: 'object',
      properties: { reason: { type: 'string', example: 'Stock arrives Monday, customer confirmed' } },
      description: 'May also be sent wrapped as { data: { reason } }.',
    },
  })
  @ApiCreatedResponse({ description: 'Payment opened', type: ProvisionedResponse })
  @ApiErrorResponse(400, '"Device stock does not cover this order yet. Give a reason (at least 5 characters) to open payment anyway."')
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(409, '"An onboarding at the <stage> stage cannot be marked provisioned"')
  async provisioned(
    @Param('applicationId') applicationId: string,
    @Body(BodyOrDataPipe) payload: { reason?: string },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.completeProvisioning.execute({
        accessToken,
        applicationId,
        reason: payload?.reason,
      });
      await this.recordDecision(
        accessToken,
        applicationId,
        'application.provisioned',
        {
          confirmedWithoutStock: result.data.confirmedWithoutStock,
          reason: result.data.reason,
        },
      );
      return result;
    });
  }

  @Post([':applicationId/payment/review', ':applicationId/payment/:paymentId/review'])
  @ApiOperation({
    summary: 'Review a wrong-amount payment',
    description:
      'Records what staff decided about a payment whose amount did not match: resolved, or refund needed. The note is kept in the activity log.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['outcome', 'note'],
      properties: {
        outcome: { type: 'string', enum: ['resolved', 'refund_needed'] },
        note: { type: 'string', example: 'Customer paid the old price; refund issued' },
      },
    },
  })
  @ApiCreatedResponse({ description: 'Review recorded', type: PaymentReviewedResponse })
  @ApiErrorResponse(400, 'outcome is not resolved or refund_needed, or note is not 5 to 500 characters; field names which.', OnboardingFieldErrorBody)
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(409, '"This application has no payment waiting for review"')
  async reviewPaymentMismatch(
    @Param('applicationId') applicationId: string,
    @Param('paymentId') paymentId: string | undefined,
    @Body(BodyOrDataPipe) payload: { outcome?: string; note?: string },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const result = await this.reviewPayment.execute({
        accessToken,
        applicationId,
        paymentId,
        outcome: payload?.outcome,
        note: payload?.note,
      });
      await this.recordDecision(
        accessToken,
        applicationId,
        'payment.mismatch_reviewed',
        { outcome: result.data.outcome, note: result.data.note, reference: result.data.reference, paymentId: result.data.paymentId },
      );
      return result;
    });
  }

  @Post([':applicationId/payment/refund', ':applicationId/payment/:paymentId/refund'])
  @ApiOperation({
    summary: 'Refund a wrong-amount payment',
    description:
      'Asks the payment provider to send the money back for a payment marked as needing a refund. Without a paymentId it targets the newest onboarding payment in mismatch. The applicant is emailed once the provider confirms the refund, which can take a while: until then the response says processing. Safe to repeat: a refunded payment answers success. If the provider refuses, the reason is kept on the payment. Renewal payments are refused.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['note'],
      properties: { note: { type: 'string', example: 'Customer paid the old price; refunding in full' } },
    },
  })
  @ApiCreatedResponse({ description: 'Refund issued', type: PaymentRefundedResponse })
  @ApiErrorResponse(400, 'note is not 5 to 500 characters; field names which.', OnboardingFieldErrorBody)
  @AdminErrors(NOT_FOUND)
  @ApiErrorResponse(409, '"Only a wrong-amount payment marked as needing a refund can be refunded", "Refund already in progress", or the provider refunded a payment that is no longer in mismatch (flagged for review)')
  @ApiErrorResponse(502, '"The payment provider refused the refund: <reason>"')
  async refundPaymentMismatch(
    @Param('applicationId') applicationId: string,
    @Param('paymentId') paymentId: string | undefined,
    @Body(BodyOrDataPipe) payload: { note?: string },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.run(async () => {
      const { actorId, ...result } = await this.refundPayment.execute({
        accessToken,
        applicationId,
        paymentId,
        note: payload?.note,
      });
      const metadata = {
        paymentId: result.data.paymentId,
        refundStatus: result.data.refundStatus,
        note: result.data.note,
        reference: result.data.reference,
        refundReference: result.data.refundReference,
        alreadyRefunded: result.data.alreadyRefunded,
      };
      const recorded = await this.recordDecision(accessToken, applicationId, 'payment.refunded', metadata);
      if (!recorded) {
        this.logger.error(`onboarding_refund_audit_lost:${applicationId}:actor=${actorId}:${JSON.stringify(metadata)}`);
      }
      return result;
    });
  }

  private requireAccessToken(authorization?: string): string {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return accessToken;
  }

  private async recordDecision(
    accessToken: string,
    applicationId: string,
    action: string,
    metadata: Record<string, unknown> = {},
  ): Promise<boolean> {
    return this.tryRecordActivityFromAccessToken(accessToken, {
      service: 'auth',
      action: `onboarding.${action}`,
      entityType: 'onboarding_application',
      entityId: applicationId,
      summary: `Onboarding ${action.replace(/[._]/g, ' ')}`,
      metadata: { applicationId, ...metadata },
    });
  }

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      rethrowActorError(error);
      if (error instanceof OnboardingValidationError) {
        throw new BadRequestException({ message: error.message, field: error.field });
      }
      if (
        error instanceof DecisionReasonRequiredError ||
        error instanceof ProvisioningReasonRequiredError ||
        error instanceof ApplicationDocumentsIncompleteError
      ) {
        throw new BadRequestException(error.message);
      }
      if (
        error instanceof ApplicationNotFoundError ||
        error instanceof ApplicationDocumentNotFoundError
      ) {
        throw new NotFoundException(error.message);
      }
      if (
        error instanceof ApplicationNotUnderReviewError ||
        error instanceof ApplicationNotProvisionableError ||
        error instanceof PaymentNotInMismatchError ||
        error instanceof PaymentNotRefundableError ||
        error instanceof RefundInProgressError ||
        error instanceof RefundStateConflictError ||
        error instanceof BusinessEmailInUseError ||
        error instanceof SetupLinkNotResendableError ||
        error instanceof PaymentLinkNotResendableError ||
        error instanceof ChangesLinkNotResendableError
      ) {
        throw new ConflictException(error.message);
      }
      rethrowDuplicateIdentity(error);
      if (error instanceof PaymentLinkResentTooSoonError || error instanceof ChangesLinkResentTooSoonError) throw new HttpException(error.message, HttpStatus.TOO_MANY_REQUESTS);
      if (error instanceof RefundRefusedError) throw new BadGatewayException(error.message);
      throw error;
    }
  }
}
