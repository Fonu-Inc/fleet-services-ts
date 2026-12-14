import {
  ConflictException,
  Res,
  Body,
  Controller,
  Get,
  NotFoundException,
  BadRequestException,
  Post,
  Inject,
  Headers,
  StreamableFile,
  Query,
} from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiProduces,
  ApiConflictResponse,
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { duplicateIdentityRule } from './organization-name-conflict';
import { EmailTakenError, UserNotFoundError } from './contexts/auth/session';
import { CreateSystemTenantUseCase, TenantContactNameRequiredError, InvalidSubscriptionPlanError } from './create-system-tenant.use-case';
import {
  SystemTenantOnboardingResponse,
  SystemTenantsListResponse,
  SystemTenantsSummaryResponse,
  SystemRevenueByMonthResponse,
  SystemTenantGrowthResponse,
} from './dto/auth.schema';
import { CreateSystemTenantDto } from './dto/create-system-tenant.dto';
import { ExportSystemTenantsUseCase } from './export-system-tenants.use-case';
import { GetSystemRevenueByMonthUseCase } from './get-system-revenue-by-month.use-case';
import { GetSystemTenantGrowthUseCase } from './get-system-tenant-growth.use-case';
import { GetSystemTenantsSummaryUseCase } from './get-system-tenants-summary.use-case';
import {
  ListSystemTenantsUseCase,
  type SystemTenantKycStatus,
  type SystemTenantPlan,
  type SystemTenantStatus,
} from './list-system-tenants.use-case';
import type { TenantOrganizationType } from './tenant-onboarding.repository';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

const userNotFoundRules = [
  ...accessTokenRules,
  on(UserNotFoundError, (e) => new NotFoundException(e.message)),
];

@ApiTags('System Tenants')
@Portals('admin')
@OnResource('admin.tenants')
@Controller('system/tenants')
export class SystemTenantsController extends BaseAuthController {
  constructor(
    @Inject(CreateSystemTenantUseCase) private readonly createSystemTenantUseCase: CreateSystemTenantUseCase,
    @Inject(ExportSystemTenantsUseCase) private readonly exportSystemTenantsUseCase: ExportSystemTenantsUseCase,
    @Inject(GetSystemTenantsSummaryUseCase) private readonly getSystemTenantsSummaryUseCase: GetSystemTenantsSummaryUseCase,
    @Inject(GetSystemRevenueByMonthUseCase)
    private readonly getSystemRevenueByMonthUseCase: GetSystemRevenueByMonthUseCase,
    @Inject(GetSystemTenantGrowthUseCase)
    private readonly getSystemTenantGrowthUseCase: GetSystemTenantGrowthUseCase,
    @Inject(ListSystemTenantsUseCase) private readonly listSystemTenantsUseCase: ListSystemTenantsUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Create tenant onboarding',
    description:
      'Allows a super admin or system admin to create a tenant onboarding record and send the bootstrap admin invite.',
  })
  @ApiCreatedResponse({ type: SystemTenantOnboardingResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to create tenants',
  })
  @ApiConflictResponse({
    description: 'A pending invite or account already exists for this email, or an organisation with this name already exists: { message, claimTypes }',
  })
  async createSystemTenant(
    @Body(BodyOrDataPipe) payload: CreateSystemTenantDto,
    @Headers('authorization') authorization?: string,
  ): Promise<SystemTenantOnboardingResponse> {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.createSystemTenantUseCase.execute({
        accessToken,
        company: payload.company,
        subscription: payload.subscription,
        deviceProvisioning: payload.deviceProvisioning,
        simAssignment: payload.simAssignment,
        features: payload.features,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'tenant.onboarding.created',
        entityType: 'tenant',
        entityId: result.data.tenantId,
        summary: 'Tenant onboarding created',
        metadata: {
          onboardingId: result.data.onboardingId,
          adminInviteEmail: result.data.adminInviteEmail,
          bootstrapRole: result.data.bootstrapRole,
          planCode: result.data.subscription.planCode,
          organizationType: result.data.company.organizationType,
        },
      });
      return result as SystemTenantOnboardingResponse;
    }, [
      ...accessTokenRules,
      duplicateIdentityRule,
      on(InvalidSubscriptionPlanError, (e) => new BadRequestException(e.message)),
      on(TenantContactNameRequiredError, (e) => new BadRequestException(e.message)),
      on(EmailTakenError, (e) => new ConflictException(e.message)),
    ]);
  }

  @Get('summary')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system tenants summary',
    description:
      'Returns tenant management summary metrics for the super admin and system admin surface.',
  })
  @ApiOkResponse({ type: SystemTenantsSummaryResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view system tenants',
  })
  async getSystemTenantsSummary(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemTenantsSummaryUseCase.execute(accessToken), userNotFoundRules);
  }

  @Get('revenue-by-month')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get platform cash collected per month',
    description:
      'Returns naira collected per Africa/Lagos month for the last N months (default 6, max 12), oldest first. Same sources as collectedThisMonthNgn.',
  })
  @ApiQuery({ name: 'months', required: false, type: Number })
  @ApiOkResponse({ type: SystemRevenueByMonthResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view platform revenue',
  })
  async getSystemRevenueByMonth(
    @Headers('authorization') authorization?: string,
    @Query('months') months?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemRevenueByMonthUseCase.execute(
      accessToken,
      months ? Number(months) : undefined,
    ), userNotFoundRules);
  }

  @Get('growth')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get cumulative tenant count per month',
    description: 'Returns how many tenants existed at the end of each Africa/Lagos month for the last N months (default 6, max 12), oldest first. Creation date is the onboarding date, else the earliest user.',
  })
  @ApiQuery({ name: 'months', required: false, type: Number })
  @ApiOkResponse({ type: SystemTenantGrowthResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view tenant growth',
  })
  async getSystemTenantGrowth(
    @Headers('authorization') authorization?: string,
    @Query('months') months?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemTenantGrowthUseCase.execute(
      accessToken,
      months ? Number(months) : undefined,
    ), userNotFoundRules);
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system tenants',
    description:
      'Returns tenant management rows for the super admin and system admin surface.',
  })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['active', 'pending', 'suspended', 'inactive'],
  })
  @ApiQuery({
    name: 'plan',
    required: false,
    enum: ['starter', 'professional', 'enterprise'],
  })
  @ApiQuery({
    name: 'planCode',
    required: false,
    type: String,
    description: 'Exact licence plan code. The legacy plan tier filter still works and combines with this one.',
  })
  @ApiQuery({
    name: 'organizationType',
    required: false,
    enum: ['enterprise', 'owner_operator'],
  })
  @ApiQuery({
    name: 'kycStatus',
    required: false,
    enum: ['not_submitted', 'pending', 'under_review', 'verified', 'rejected'],
  })
  @ApiQuery({ name: 'revenueFrom', required: false, type: Number })
  @ApiQuery({ name: 'revenueTo', required: false, type: Number })
  @ApiQuery({ name: 'lastActiveFrom', required: false, type: String })
  @ApiQuery({ name: 'lastActiveTo', required: false, type: String })
  @ApiOkResponse({ type: SystemTenantsListResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view system tenants',
  })
  async listSystemTenants(
    @Headers('authorization') authorization?: string,
    @Query('search') search?: string,
    @Query('status') status?: SystemTenantStatus,
    @Query('plan') plan?: SystemTenantPlan,
    @Query('planCode') planCode?: string,
    @Query('organizationType') organizationType?: TenantOrganizationType,
    @Query('kycStatus') kycStatus?: SystemTenantKycStatus,
    @Query('revenueFrom') revenueFrom?: string,
    @Query('revenueTo') revenueTo?: string,
    @Query('lastActiveFrom') lastActiveFrom?: string,
    @Query('lastActiveTo') lastActiveTo?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listSystemTenantsUseCase.execute(accessToken, {
      search,
      status,
      plan,
      planCode: planCode?.trim() || undefined,
      organizationType,
      kycStatus,
      revenueFrom: this.parseNumericQuery(revenueFrom),
      revenueTo: this.parseNumericQuery(revenueTo),
      lastActiveFrom,
      lastActiveTo,
    }), userNotFoundRules);
  }

  @Get('export')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Export system tenants',
    description:
      'Exports tenant management rows as a CSV file using the same filters as the tenant list endpoint.',
  })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['active', 'pending', 'suspended', 'inactive'],
  })
  @ApiQuery({
    name: 'plan',
    required: false,
    enum: ['starter', 'professional', 'enterprise'],
  })
  @ApiQuery({
    name: 'planCode',
    required: false,
    type: String,
    description: 'Exact licence plan code. The legacy plan tier filter still works and combines with this one.',
  })
  @ApiQuery({
    name: 'organizationType',
    required: false,
    enum: ['enterprise', 'owner_operator'],
  })
  @ApiQuery({
    name: 'kycStatus',
    required: false,
    enum: ['not_submitted', 'pending', 'under_review', 'verified', 'rejected'],
  })
  @ApiQuery({ name: 'revenueFrom', required: false, type: Number })
  @ApiQuery({ name: 'revenueTo', required: false, type: Number })
  @ApiQuery({ name: 'lastActiveFrom', required: false, type: String })
  @ApiQuery({ name: 'lastActiveTo', required: false, type: String })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'CSV export of system tenants',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to export system tenants',
  })
  async exportSystemTenants(
    @Headers('authorization') authorization: string | undefined,
    @Query('search') search: string | undefined,
    @Query('status') status: SystemTenantStatus | undefined,
    @Query('plan') plan: SystemTenantPlan | undefined,
    @Query('planCode') planCode: string | undefined,
    @Query('organizationType') organizationType: TenantOrganizationType | undefined,
    @Query('kycStatus') kycStatus: SystemTenantKycStatus | undefined,
    @Query('revenueFrom') revenueFrom: string | undefined,
    @Query('revenueTo') revenueTo: string | undefined,
    @Query('lastActiveFrom') lastActiveFrom: string | undefined,
    @Query('lastActiveTo') lastActiveTo: string | undefined,
    @Res({ passthrough: true })
    response: { setHeader(name: string, value: string): void },
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const exported = await this.exportSystemTenantsUseCase.execute(
        accessToken,
        {
          search,
          status,
          plan,
          planCode: planCode?.trim() || undefined,
          organizationType,
          kycStatus,
          revenueFrom: this.parseNumericQuery(revenueFrom),
          revenueTo: this.parseNumericQuery(revenueTo),
          lastActiveFrom,
          lastActiveTo,
        },
      );
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${exported.filename}"`,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.tenants.exported',
        entityType: 'tenant',
        entityId: 'system-tenants',
        summary: 'Exported system tenants',
        metadata: {
          filters: {
            search: search ?? null,
            status: status ?? null,
            plan: plan ?? null,
          },
          exportedRowCount: exported.csv
            ? Math.max(exported.csv.split('\n').length - 1, 0)
            : 0,
        },
      });
      return new StreamableFile(Buffer.from(exported.csv, 'utf8'));
    }, userNotFoundRules);
  }
}
