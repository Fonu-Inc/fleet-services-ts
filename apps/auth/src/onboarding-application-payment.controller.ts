import { Body, Controller, Get, Headers, Inject, Optional, Param, Post, Put, UseGuards, UseInterceptors } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrorBody, ApiErrorResponse, ApiValidationErrorBody, OnboardingFieldErrorBody } from './dto/api-error.dto';
import { ActivityLogService } from './activity-log.service';
import { DeviceOrderService } from './contexts/device-orders/application/device-order.service';
import { SignupDeviceOrders } from './contexts/device-orders/application/signup-device-orders';
import { GetOnboardingApplicationUseCase } from './contexts/onboarding/application/use-cases/get-onboarding-application.use-case';
import { BaseAuthController } from './base.controller';
import { Portals } from '@shared/access';
import {
  ConfirmOnboardingVerificationCodeUseCase,
  CompleteApplicationPaymentUseCase,
  CreateApplicationPaymentUseCase,
  GetApplicationOrderUseCase,
  OnboardingApplicationRateLimitGuard,
  SendOnboardingVerificationCodeUseCase,
  SetBillingEmailUseCase,
  VerifyApplicationPaymentUseCase,
} from '@auth/onboarding';
import { BillingEmailDto, VerificationCodeDto } from './dto/onboarding-application.dto';
import {
  ApplicationOrderResponse,
  ApplicationPaymentResponse,
  OnboardingStockReviewResponse,
  BillingEmailResponse,
  OnboardingApplicationResponse,
  VerificationCodeSentResponse,
} from './dto/onboarding-application-response.dto';
import { ScheduledInstallationResponse } from './dto/installation-response.dto';
import { ScheduleInstallationUseCase } from '@auth/installation';
import { ScheduleInstallationDto } from './dto/schedule-installation.dto';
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
export class OnboardingApplicationPaymentController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(SendOnboardingVerificationCodeUseCase)
    private readonly sendCode: SendOnboardingVerificationCodeUseCase,
    @Inject(ConfirmOnboardingVerificationCodeUseCase)
    private readonly confirmCode: ConfirmOnboardingVerificationCodeUseCase,
    @Inject(GetApplicationOrderUseCase)
    private readonly applicationOrder: GetApplicationOrderUseCase,
    @Inject(CreateApplicationPaymentUseCase)
    private readonly startPayment: CreateApplicationPaymentUseCase,
    @Inject(CompleteApplicationPaymentUseCase)
    private readonly completePayment: CompleteApplicationPaymentUseCase,
    @Inject(VerifyApplicationPaymentUseCase)
    private readonly verifyApplicationPayment: VerifyApplicationPaymentUseCase,
    @Inject(AppConfigService)
    private readonly appConfig: AppConfigService,
    @Inject(SetBillingEmailUseCase)
    private readonly setBillingEmail: SetBillingEmailUseCase,
    @Inject(ScheduleInstallationUseCase)
    private readonly scheduleInstallation: ScheduleInstallationUseCase,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Optional() @Inject(DeviceOrderService) private readonly deviceOrders?: DeviceOrderService,
    @Optional() @Inject(SignupDeviceOrders) private readonly signupOrders?: SignupDeviceOrders,
  ) {
    super(activityLogService);
  }

  @Put(':applicationId/billing-email')
  @ApiOperation({
    summary: 'Set the billing email',
    description:
      'Where the invoice and receipt go. Changing it clears its verification, so a code has to be confirmed again before payment.',
  })
  @ApiBody({ type: BillingEmailDto })
  @ApiOkResponse({
    description: 'Billing email saved',
    type: BillingEmailResponse,
  })
  @ApiErrorResponse(400, 'The address is not a valid email: { message, field }', OnboardingFieldErrorBody)
  @TokenErrors()
  @ApiErrorResponse(409, `Past the payment stage or already paid: ${NOT_EDITABLE}`)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('billing_email_set', 'Billing email set')
  async billingEmail(
    @Param('applicationId') applicationId: string,
    @Body('billingEmail') billingEmail?: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.setBillingEmail.execute({
        applicationId,
        applicationToken: token,
        billingEmail,
      }),
    );
  }

  @Post(':applicationId/verify/billing-email/send')
  @ApiOperation({
    summary: 'Send the billing email verification code',
    description: 'Sends a 6 digit code to the billing address.',
  })
  @ApiCreatedResponse({ description: 'Code sent', type: VerificationCodeSentResponse })
  @ApiErrorResponse(
    400,
    'No billing email yet: { message: "Set a billing email before requesting a code for it", field: "billingEmail" }',
    OnboardingFieldErrorBody,
  )
  @TokenErrors(NOT_FOUND, CodeSendLimited)
  @ApiErrorResponse(409, `Past the payment stage or already paid: ${NOT_EDITABLE}`)
  @ApiErrorResponse(503, '"Could not send the billing_email verification code"')
  @ApplicationTokenHeader()
  async sendBillingEmailCode(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.sendCode.execute({
        applicationId,
        applicationToken: token,
        channel: 'billing_email',
      }),
    );
  }

  @Post(':applicationId/verify/billing-email')
  @ApiOperation({ summary: 'Verify the billing email code' })
  @ApiBody({ type: VerificationCodeDto })
  @ApiCreatedResponse({ description: 'Billing email verified', type: OnboardingApplicationResponse })
  @ApiErrorResponse(
    400,
    '"The verification code is incorrect or has expired", or "Too many incorrect attempts, request a new code". Not 6 digits: { message, field: "code" }.',
    ApiErrorBody,
    OnboardingFieldErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(409, `Past the payment stage or already paid: ${NOT_EDITABLE}`)
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('billing_email_verified', 'Billing email verified')
  async verifyBillingEmail(
    @Param('applicationId') applicationId: string,
    @Body('code') code?: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.confirmCode.execute({
        applicationId,
        applicationToken: token,
        channel: 'billing_email',
        code,
      }),
    );
  }

  @Post(':applicationId/device-stock/review')
  @ApiOperation({ summary: 'Review original devices and explicitly selected stock alternatives' })
  @ApiCreatedResponse({ description: 'Review, or null when the application is not eligible for this checkout', type: OnboardingStockReviewResponse })
  @ApiErrorResponse(400, 'Invalid device selections')
  @ApiErrorResponse(503, 'Stock could not be checked')
  @TokenErrors()
  @ApplicationTokenHeader()
  async reviewDeviceStock(
    @Param('applicationId') applicationId: string,
    @Body('selections') selections: unknown,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(async () => ({ status:true,message:'success',
      data:await this.applicationOrder.reviewStock(applicationId,token,selections ?? []) }));
  }

  @Post(':applicationId/payment')
  @ApiOperation({
    summary: 'Start the payment',
    description:
      'Initialises a charge for the order. The amount is computed from the application, so a request cannot name its own price.',
  })
  @ApiBody({
    required: false,
    schema: {
      type: 'object',
      properties: {
        redirectUrl: { type: 'string', description: 'Where the provider returns the applicant after paying.' },
        expectedDeviceCount: { type: 'integer', description: 'The device quantity the customer reviewed before paying.' },
        stockReview: { type: 'object', description: 'Reviewed mix fingerprint and explicit replacements.' },
      },
    },
  })
  @ApiCreatedResponse({ description: 'Payment initialised', type: ApplicationPaymentResponse })
  @ApiErrorResponse(400, '"Verify the billing email before paying"')
  @TokenErrors()
  @ApiErrorResponse(
    409,
    '"An application at the <stage> stage cannot be paid for", "This application is already paid", "No M2M licence plan was chosen", "The chosen M2M licence plan is no longer available", "No devices were requested", or code NOT_ENOUGH_STOCK with { lines: [{ modelId, available, requested }] } when the reviewed devices cannot all be reserved',
  )
  @ApiErrorResponse(
    402,
    'The provider refused to initialise the charge: "The payment provider refused to start this payment. Try again shortly."',
  )
  @ApiErrorResponse(503, '"No payment provider is configured"')
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('payment_started', 'Payment started')
  async pay(
    @Param('applicationId') applicationId: string,
    @Body('redirectUrl') redirectUrl?: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
    @Body('expectedDeviceCount') expectedDeviceCount?: number,
    @Body('stockReview') stockReview?: unknown,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() => {
      const input = {
        applicationId,
        applicationToken: token,
        redirectUrl,
        expectedDeviceCount,
        stockReview,
      };
      return this.appConfig.payment.demoMode
        ? this.completePayment.execute(input)
        : this.startPayment.execute(input);
    });
  }

  @Get(':applicationId/device-orders')
  @ApiOperation({
    summary: 'Device orders of this sign-up',
    description: 'One order per model, reserved when Pay is pressed and allocated once the payment is confirmed. Newest first: { orders: [Order] }.',
  })
  @ApiOkResponse({
    description: 'The sign-up\'s device orders',
    schema: { type: 'object', properties: { status: { type: 'boolean' }, message: { type: 'string' },
      data: { type: 'object', properties: { orders: { type: 'array', items: { type: 'object' } } } } } },
  })
  @TokenErrors()
  @ApplicationTokenHeader()
  async deviceOrdersOf(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(async () => {
      const application = await this.getApplication.resolve(applicationId, token);
      const rows = this.signupOrders?.enabled ? await this.signupOrders.forApplication(application.id) : [];
      return { status: true, message: 'success', data: { orders: rows.length && this.deviceOrders ? await this.deviceOrders.present(rows) : [] } };
    });
  }

  @Post(':applicationId/payment/verify')
  @ApiOperation({
    summary: 'Check the payment with the provider',
    description:
      'For when the provider callback is late: asks the provider about the latest pending charge and, if it was paid, confirms it the same way the callback would. Safe to repeat; an already-confirmed payment just returns the order. Answers like GET order.',
  })
  @ApiCreatedResponse({ description: 'Order returned', type: ApplicationOrderResponse })
  @TokenErrors()
  @ApplicationTokenHeader()
  async verifyPayment(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() => this.verifyApplicationPayment.execute(applicationId, token));
  }

  @Post(':applicationId/installation')
  @ApiOperation({
    summary: 'Schedule the installation',
    description:
      'Books the fitting and assigns an installer. Every paid-for device is assigned to one vehicle, and no vehicle takes two. The account setup link is emailed once this succeeds.',
  })
  @ApiCreatedResponse({
    description:
      'Installation scheduled. message says whether an installer was assigned at once.',
    type: ScheduledInstallationResponse,
  })
  @ApiErrorResponse(
    400,
    'Every field error is { message, field }. The date errors ("The installation date is not a date", "An installation must be booked at least one day ahead", "An installation cannot be booked more than 90 days ahead") name field "scheduledDate". The assignment errors ("<n> device(s) were paid for but <m> were assigned", "Device <i> is not on this order", "Device <i> was assigned twice", "A device was assigned to a vehicle that is not on this application", "<vehicleId> already has a device assigned to it") name field "assignments", and add deviceIndex when the error is about one device. An unknown property gives the ValidationPipe array body. The body is validated before the stage is checked, so a bad body is a 400 at any stage.',
    OnboardingFieldErrorBody,
    ApiValidationErrorBody,
    ApiErrorBody,
  )
  @TokenErrors()
  @ApiErrorResponse(
    409,
    '"An onboarding at the <stage> stage cannot be scheduled", "This application has no tenant yet", or "An installation is already scheduled"',
  )
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('installation_scheduled', 'Installation scheduled')
  async schedule(
    @Param('applicationId') applicationId: string,
    @Body() payload: ScheduleInstallationDto,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.scheduleInstallation.execute({
        applicationId,
        applicationToken: token,
        scheduledDate: payload.scheduledDate,
        timeSlot: payload.timeSlot,
        addressLine: payload.addressLine,
        city: payload.city,
        state: payload.state,
        addressLatitude: payload.addressLatitude,
        addressLongitude: payload.addressLongitude,
        siteContactName: payload.siteContactName,
        siteContactPhone: payload.siteContactPhone,
        notes: payload.notes,
        requiredCapabilities: payload.requiredCapabilities,
        assignments: payload.assignments ?? [],
      }),
    );
  }
}
