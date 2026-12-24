import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { CheckEmailAvailabilityUseCase } from './contexts/onboarding/email-availability/check-email-availability.use-case';
import { ApiBody, ApiCreatedResponse, ApiOkResponse, ApiQuery, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorBody,
  ApiErrorResponse,
  ApiValidationErrorBody,
  DuplicateIdentityErrorBody,
  OnboardingFieldErrorBody,
} from './dto/api-error.dto';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { Portals } from '@shared/access';
import {
  buildOnboardingVehicleCsvTemplate,
  CreateOnboardingApplicationUseCase,
  EmailCheckRateLimitGuard,
  GetIndemnityTemplateUseCase,
  GetM2mLicensePlansUseCase,
  GetOnboardingApplicationUseCase,
  ONBOARDING_VEHICLE_CSV_COLUMNS,
  OnboardingApplicationRateLimitGuard,
  RESUME_REPLY,
  ResumeOnboardingApplicationUseCase,
  UpdateOnboardingApplicationUseCase,
} from '@auth/onboarding';
import { validateBusinessEmail } from '@auth/onboarding/domain/onboarding-application.validation';
import {
  ApplicationTelecomMasterUseCases,
  TelecomMasterInvalidInputError,
  TelecomMasterNumberUnavailableError,
} from '@auth/sims/application/use-cases/telecom-master.use-cases';
import {
  OnboardingApplicationDto,
  ResumeApplicationDto,
  VerifyTelecomMasterNumberDto,
  VerifiedTelecomMasterNumberResponse,
} from './dto/onboarding-application.dto';
import {
  ListPickupLocationsUseCase,
} from './contexts/onboarding/application/use-cases/application-fulfilment.use-cases';
import {
  CreatedOnboardingApplicationResponse,
  IndemnityAgreementResponse,
  EmailAvailabilityResponse,
  M2mPlansResponse,
  PickupLocationsResponse,
  OnboardingApplicationResponse,
  ResumeApplicationResponse,
  VehicleCsvColumnsResponse,
} from './dto/onboarding-application-response.dto';
import { OnboardingActivityInterceptor, RecordsApplicationActivity } from './onboarding-activity.interceptor';
import { errorMessage, on, rethrowAs } from '@shared/errors';
import { MinResponseTime } from './min-response-time.interceptor';
import {
  APPLICATION_TOKEN_HEADER,
  RateLimited,
  NOT_EDITABLE,
  FIELD_OR_WHITELIST,
  TokenErrors,
  ApplicationTokenHeader,
  runOnboarding,
  requireApplicationToken,
} from './onboarding-applications.shared';

// The two methods the CSV download needs. Typed here rather than pulled from
// express so the controller does not depend on the HTTP adapter in use.
type FileResponse = {
  setHeader(name: string, value: string): void;
  send(body: string): void;
};

@ApiTags('Onboarding Applications')
@Portals('public')
@Controller('onboarding/applications')
@UseGuards(OnboardingApplicationRateLimitGuard)
@UseInterceptors(OnboardingActivityInterceptor)
export class OnboardingApplicationsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(CreateOnboardingApplicationUseCase)
    private readonly createApplication: CreateOnboardingApplicationUseCase,
    @Inject(GetOnboardingApplicationUseCase)
    private readonly getApplication: GetOnboardingApplicationUseCase,
    @Inject(UpdateOnboardingApplicationUseCase)
    private readonly updateApplication: UpdateOnboardingApplicationUseCase,
    @Inject(GetM2mLicensePlansUseCase)
    private readonly m2mPlans: GetM2mLicensePlansUseCase,
    @Inject(GetIndemnityTemplateUseCase)
    private readonly indemnityTemplate: GetIndemnityTemplateUseCase,
    @Inject(ResumeOnboardingApplicationUseCase)
    private readonly resumeApplication: ResumeOnboardingApplicationUseCase,
    @Inject(CheckEmailAvailabilityUseCase)
    private readonly emailAvailability: CheckEmailAvailabilityUseCase,
    @Inject(ListPickupLocationsUseCase)
    private readonly pickupLocations: ListPickupLocationsUseCase,
    @Inject(ApplicationTelecomMasterUseCases)
    private readonly telecomMaster: ApplicationTelecomMasterUseCases,
  ) {
    super(activityLogService);
  }

  @Post()
  @UseGuards(EmailCheckRateLimitGuard)
  @ApiOperation({
    summary: 'Start an onboarding application',
    description:
      'Creates a draft application from the landing page and returns the application token. No account is created at this point.',
  })
  @ApiCreatedResponse({
    description: 'Draft application created',
    type: CreatedOnboardingApplicationResponse,
  })
  @ApiErrorResponse(400, FIELD_OR_WHITELIST, OnboardingFieldErrorBody, ApiValidationErrorBody)
  @ApiErrorResponse(
    409,
    '"An account or application already exists for this email", or an identity detail already on another application: { message, claimTypes }',
    ApiErrorBody,
    DuplicateIdentityErrorBody,
  )
  @ApiErrorResponse(403, '{ message, code: "registration_closed" }: Platform Admin has turned off new tenant registration')
  @RateLimited()
  @RecordsApplicationActivity('created', 'Application started')
  async create(@Body() payload: OnboardingApplicationDto) {
    return runOnboarding(() => this.createApplication.execute(payload));
  }

  @Get('m2m-plans')
  @ApiOperation({
    summary: 'List the M2M licence plans',
    description:
      'The plans shown on the customer details step. Each is one price per account per cycle, with a first year price and a renewal price.',
  })
  @ApiOkResponse({ description: 'Plans returned', type: M2mPlansResponse })
  @RateLimited()
  async listM2mPlans() {
    return this.m2mPlans.execute();
  }

  @Get('pickup-locations')
  @ApiOperation({
    summary: 'List MTN pickup points',
    description:
      'Connect Stores and Service Centres an applicant can collect devices from, ordered by state and area. isDemo marks placeholder rows until MTN\'s list is loaded.',
  })
  @ApiOkResponse({ description: 'Pickup points returned', type: PickupLocationsResponse })
  @RateLimited()
  async listPickupLocations() {
    return this.pickupLocations.execute();
  }

  @Get('email-availability')
  @UseGuards(EmailCheckRateLimitGuard)
  @ApiOperation({
    summary: 'Check whether a business email can still be used',
    description:
      'Called while the applicant types. available is false when an account or an open application already uses the address. The save still answers 409 if the address was taken in between. Pass applicationId while editing so the application does not count against itself.',
  })
  @ApiQuery({ name: 'email', required: true })
  @ApiQuery({ name: 'applicationId', required: false })
  @ApiOkResponse({ description: 'Availability returned', type: EmailAvailabilityResponse })
  @ApiErrorResponse(400, 'The address is not a valid email: { message, field: "businessEmail" }', OnboardingFieldErrorBody)
  @RateLimited()
  async checkEmailAvailability(@Query('email') email?: string, @Query('applicationId') applicationId?: string) {
    return runOnboarding(() => this.emailAvailability.execute(email, applicationId));
  }

  @Post('telecom-master/verify')
  @ApiOperation({
    summary: 'Check an existing MTN number for the Telecom Master',
    description:
      'MTN Nigeria prefix, not already a live Telecom Master, not a tracking device SIM. No MTN subscriber lookup exists yet. Public because it runs before the application exists; create/update re-check the format.',
  })
  @ApiBody({ type: VerifyTelecomMasterNumberDto })
  @ApiCreatedResponse({ description: 'Number accepted', type: VerifiedTelecomMasterNumberResponse })
  @ApiErrorResponse(400, '{ message, field: "telecomMasterMsisdn" }: not an MTN Nigeria number', OnboardingFieldErrorBody)
  @ApiErrorResponse(409, '{ message, field: "telecomMasterMsisdn" }: already a Telecom Master or a device SIM', OnboardingFieldErrorBody)
  @RateLimited()
  async verifyTelecomMasterNumber(@Body('msisdn') msisdn?: string) {
    return rethrowAs(() => this.telecomMaster.verify(msisdn), [
      on(TelecomMasterInvalidInputError, (e) => new BadRequestException({ message: e.message, field: 'telecomMasterMsisdn' })),
      on(TelecomMasterNumberUnavailableError, (e) => new ConflictException({ message: e.message, field: 'telecomMasterMsisdn' })),
    ]);
  }

  @Post('resume')
  @MinResponseTime()
  @ApiOperation({
    summary: 'Email a link back into an open application',
    description:
      'Sends a fresh link to the verified business email and retires the previous one. The reply is the same whether or not an application exists for the address.',
  })
  @ApiBody({ type: ResumeApplicationDto })
  @ApiCreatedResponse({
    description: 'Request accepted',
    type: ResumeApplicationResponse,
  })
  @ApiErrorResponse(400, 'The address is not a valid email: { message, field: "businessEmail" }', OnboardingFieldErrorBody)
  @RateLimited()
  async resume(@Body('businessEmail') businessEmail?: string) {
    return runOnboarding(async () => {
      const email = validateBusinessEmail(businessEmail);
      // After the answer: sending mail only for an open application would make it slower than an unknown address.
      void this.resumeApplication.execute(email).catch((error: unknown) =>
        this.logger.warn(`onboarding_resume_failed:${errorMessage(error)}`));
      return RESUME_REPLY;
    });
  }

  @Get('indemnity-agreement')
  @ApiOperation({
    summary: 'Read the indemnity agreement',
    description:
      'The wording currently in force, with the version to send back when signing.',
  })
  @ApiOkResponse({
    description: 'Agreement returned',
    type: IndemnityAgreementResponse,
  })
  @RateLimited()
  @ApiErrorResponse(503, '"No indemnity agreement is published"')
  async readIndemnityAgreement() {
    return runOnboarding(() => this.indemnityTemplate.execute());
  }

  @Get('vehicle-import/template')
  @ApiOperation({
    summary: 'Download the vehicle CSV template',
    description:
      'Returns the column layout the vehicle import expects, with one example row.',
  })
  @ApiOkResponse({
    description: 'CSV file',
    content: { 'text/csv': { schema: { type: 'string', format: 'binary' } } },
  })
  @RateLimited()
  downloadVehicleTemplate(@Res() res: FileResponse): void {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename=vehicle-import-template.csv',
    );
    res.send(buildOnboardingVehicleCsvTemplate());
  }

  @Get('vehicle-import/columns')
  @ApiOperation({
    summary: 'Describe the vehicle CSV columns',
    description:
      'The column list behind the template, so the upload screen can explain the format without parsing a CSV.',
  })
  @ApiOkResponse({ description: 'Column definitions', type: VehicleCsvColumnsResponse })
  @RateLimited()
  describeVehicleColumns() {
    return {
      status: true,
      message: 'success',
      data: { columns: ONBOARDING_VEHICLE_CSV_COLUMNS },
    };
  }

  @Get(':applicationId')
  @ApiOperation({
    summary: 'Get an application',
    description:
      'Returns the application, its documents and which required documents are still missing. Requires the application token.',
  })
  @ApiOkResponse({ description: 'Application returned', type: OnboardingApplicationResponse })
  @TokenErrors()
  @ApplicationTokenHeader()
  async get(
    @Param('applicationId') applicationId: string,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() => this.getApplication.execute(applicationId, token));
  }

  @Patch(':applicationId')
  @UseGuards(EmailCheckRateLimitGuard)
  @ApiOperation({
    summary: 'Update application details',
    description:
      'Replaces the organization and contact details. Changing a verified email or phone clears that verification.',
  })
  @ApiOkResponse({ description: 'Application updated', type: OnboardingApplicationResponse })
  @ApiErrorResponse(400, FIELD_OR_WHITELIST, OnboardingFieldErrorBody, ApiValidationErrorBody)
  @TokenErrors()
  @ApiErrorResponse(
    409,
    `${NOT_EDITABLE}, "An account or application already exists for this email", or an identity detail already on another application: { message, claimTypes }`,
    ApiErrorBody,
    DuplicateIdentityErrorBody,
  )
  @ApplicationTokenHeader()
  @RecordsApplicationActivity('details_updated', 'Application details updated')
  async update(
    @Param('applicationId') applicationId: string,
    @Body() payload: OnboardingApplicationDto,
    @Headers(APPLICATION_TOKEN_HEADER) applicationToken?: string,
  ) {
    const token = requireApplicationToken(applicationToken);
    return runOnboarding(() =>
      this.updateApplication.execute(applicationId, token, payload),
    );
  }
}
