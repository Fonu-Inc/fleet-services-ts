import {
  ConflictException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  BadRequestException,
  Post,
  Inject,
  Headers,
  Patch,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiOperation,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { duplicateIdentityRule } from './organization-name-conflict';
import { EmailTakenError, UserNotFoundError } from './contexts/auth/session';
import { SystemTenantDetailResponse, SystemTenantInviteActionResponse } from './dto/auth.schema';
import { UpdateSystemTenantStatusDto } from './dto/update-system-tenant-status.dto';
import { UpdateSystemTenantDto } from './dto/update-system-tenant.dto';
import { ConvertTenantTrialDto, ExtendTenantTrialDto } from './dto/tenant-trial.dto';
import { UpdateTenantQuotasDto } from './dto/update-tenant-quotas.dto';
import {
  ConvertTenantTrialUseCase,
  ExtendTenantTrialUseCase,
  InvalidTenantTrialError,
  TenantTrialNotFoundError,
  TenantTrialStateError,
} from './tenant-trial.use-cases';
import { InvalidTenantQuotasError, UpdateTenantQuotasUseCase } from './update-tenant-quotas.use-case';
import { GetSystemTenantUseCase, SystemTenantNotFoundError } from './get-system-tenant.use-case';
import { GetSystemTenantBillingUseCase } from './get-system-tenant-billing.use-case';
import { SystemTenantInviteResendConflictError, ResendSystemTenantInviteUseCase } from './resend-system-tenant-invite.use-case';
import { InvalidSystemDeviceProvisioningError } from '@auth/device-catalog/domain/system-device-model.errors';
import {
  SystemTenantStatusConflictError,
  SystemTenantStatusReasonRequiredError,
  UpdateSystemTenantStatusUseCase,
} from './update-system-tenant-status.use-case';
import { UpdateSystemTenantUseCase, SystemTenantUpdateConflictError } from './update-system-tenant.use-case';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

const tenantAndUserNotFoundRules = [
  ...accessTokenRules,
  on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
  on(UserNotFoundError, (e) => new NotFoundException(e.message)),
];

const trialRules = [
  ...accessTokenRules,
  on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
  on(TenantTrialNotFoundError, (e) => new NotFoundException(e.message)),
  on(InvalidTenantTrialError, (e) => new BadRequestException(e.message)),
  on(TenantTrialStateError, (e) => new ConflictException(e.message)),
];

@ApiTags('System Tenants')
@Portals('admin')
@OnResource('admin.tenants')
@Controller('system/tenants')
export class SystemTenantAccountController extends BaseAuthController {
  constructor(
    @Inject(GetSystemTenantUseCase) private readonly getSystemTenantUseCase: GetSystemTenantUseCase,
    @Inject(GetSystemTenantBillingUseCase) private readonly getSystemTenantBillingUseCase: GetSystemTenantBillingUseCase,
    @Inject(ResendSystemTenantInviteUseCase) private readonly resendSystemTenantInviteUseCase: ResendSystemTenantInviteUseCase,
    @Inject(UpdateSystemTenantStatusUseCase) private readonly updateSystemTenantStatusUseCase: UpdateSystemTenantStatusUseCase,
    @Inject(UpdateSystemTenantUseCase) private readonly updateSystemTenantUseCase: UpdateSystemTenantUseCase,
    @Inject(UpdateTenantQuotasUseCase) private readonly updateTenantQuotasUseCase: UpdateTenantQuotasUseCase,
    @Inject(ExtendTenantTrialUseCase) private readonly extendTenantTrialUseCase: ExtendTenantTrialUseCase,
    @Inject(ConvertTenantTrialUseCase) private readonly convertTenantTrialUseCase: ConvertTenantTrialUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Get(':tenantId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system tenant detail',
    description:
      'Returns the detailed tenant management payload for a single tenant.',
  })
  @ApiOkResponse({ type: SystemTenantDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view system tenants',
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  async getSystemTenant(
    @Param('tenantId') tenantId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemTenantUseCase.execute(accessToken, tenantId), tenantAndUserNotFoundRules);
  }

  @Patch(':tenantId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update system tenant',
    description:
      'Allows a super admin or system admin to update tenant onboarding metadata and branding. For activated tenants, login identity fields remain immutable.',
  })
  @ApiOkResponse({ type: SystemTenantDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to update tenants',
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiConflictResponse({
    description:
      'Requested changes are incompatible with the tenant current activation state, or an organisation with this name already exists: { message, claimTypes }',
  })
  async updateSystemTenant(
    @Param('tenantId') tenantId: string,
    @Body(BodyOrDataPipe) payload: UpdateSystemTenantDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.updateSystemTenantUseCase.execute({
        accessToken,
        tenantId,
        company: payload.company,
        subscription: payload.subscription,
        deviceProvisioning: payload.deviceProvisioning,
        simAssignment: payload.simAssignment,
        features: payload.features,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.tenant.updated',
        entityType: 'tenant',
        entityId: tenantId,
        summary: 'Tenant updated',
        metadata: {
          updatedSections: {
            company: Boolean(payload.company),
            subscription: Boolean(payload.subscription),
            deviceProvisioning: Boolean(payload.deviceProvisioning),
            simAssignment: Boolean(payload.simAssignment),
            features: Boolean(payload.features),
          },
        },
      });
      return result;
    }, [
      ...accessTokenRules,
      duplicateIdentityRule,
      on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
      on(InvalidSystemDeviceProvisioningError, (e) => new BadRequestException(e.message)),
      on(SystemTenantUpdateConflictError, (e) => new ConflictException(e.message)),
      on(EmailTakenError, (e) => new ConflictException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }

  @Post(':tenantId/invite/resend')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Resend tenant onboarding invite',
    description:
      'Reissues the bootstrap invite for a tenant that is still pending activation.',
  })
  @ApiOkResponse({ type: SystemTenantInviteActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to resend tenant onboarding invites',
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiConflictResponse({
    description:
      'Tenant does not have a resendable onboarding invite in its current state',
  })
  async resendSystemTenantInvite(
    @Param('tenantId') tenantId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.resendSystemTenantInviteUseCase.execute({
        accessToken,
        tenantId,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'tenant.onboarding.invite.resent',
        entityType: 'tenant',
        entityId: tenantId,
        summary: 'Tenant onboarding invitation resent',
        metadata: {
          email: result.data.email,
          role: result.data.role,
        },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
      on(SystemTenantInviteResendConflictError, (e) => new ConflictException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }

  @Patch(':tenantId/status')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update system tenant status',
    description:
      'Allows a super admin or system admin to suspend or reactivate a tenant by updating all tenant user accounts.',
  })
  @ApiOkResponse({ type: SystemTenantDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to change tenant status',
  })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  @ApiConflictResponse({
    description:
      'Tenant status cannot be changed in its current onboarding state',
  })
  async updateSystemTenantStatus(
    @Param('tenantId') tenantId: string,
    @Body(BodyOrDataPipe) payload: UpdateSystemTenantStatusDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.updateSystemTenantStatusUseCase.execute({
        accessToken,
        tenantId,
        status: payload.status,
        reason: payload.reason,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action:
          payload.status === 'active'
            ? 'system.tenant.reactivated'
            : 'system.tenant.suspended',
        entityType: 'tenant',
        entityId: tenantId,
        summary:
          payload.status === 'active'
            ? 'Tenant reactivated'
            : 'Tenant suspended',
        metadata: {
          requestedStatus: payload.status,
          resultingStatus: result.data.tenant.status,
          ...(payload.reason ? { reason: payload.reason } : {}),
          ...(result.assets ? { assets: result.assets } : {}),
        },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
      on(SystemTenantStatusConflictError, (e) => new ConflictException(e.message)),
      on(SystemTenantStatusReasonRequiredError, (e) => new BadRequestException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }

  @Get(':tenantId/billing')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'A tenant billing facts',
    description:
      'Plan, licence end, open invoice, last payment, enforcement stage, wallet and cash collected this month. Anything not on record is null.',
  })
  @ApiOkResponse({ description: 'The tenant billing facts' })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  async getTenantBilling(
    @Param('tenantId') tenantId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemTenantBillingUseCase.execute(accessToken, tenantId), tenantAndUserNotFoundRules);
  }

  @Patch(':tenantId/quotas')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Set per-tenant limits',
    description:
      'Overrides the plan limit for vehicles, drivers, devices and SIMs for one tenant. null removes an override. Enforced by fleet and SIM registration. A reason of 5 to 500 characters is required and recorded.',
  })
  @ApiOkResponse({ description: 'The plan limits, overrides and effective limits' })
  @ApiBadRequestResponse({ description: 'Invalid limit or reason' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to change tenant limits' })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  async updateTenantQuotas(
    @Param('tenantId') tenantId: string,
    @Body(BodyOrDataPipe) payload: UpdateTenantQuotasDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const { audit, ...result } = await this.updateTenantQuotasUseCase.execute({
        accessToken,
        tenantId,
        changes: {
          vehicles: payload.vehicles,
          drivers: payload.drivers,
          devices: payload.devices,
          sims: payload.sims,
        },
        reason: payload.reason,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.tenant.quotas_changed',
        entityType: 'tenant',
        entityId: tenantId,
        summary: 'Tenant limits changed',
        metadata: { before: audit.before, after: audit.after, reason: audit.reason },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
      on(InvalidTenantQuotasError, (e) => new BadRequestException(e.message)),
    ]);
  }

  @Post(':tenantId/trial/extend')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Extend a tenant trial',
    description: 'Adds 1 to 365 days to the trial end, counted from today when the trial already ended.',
  })
  @ApiOkResponse({ description: 'The trial after the change' })
  @ApiNotFoundResponse({ description: 'Tenant or trial not found' })
  @ApiConflictResponse({ description: 'The trial was already converted' })
  async extendTenantTrial(
    @Param('tenantId') tenantId: string,
    @Body(BodyOrDataPipe) payload: ExtendTenantTrialDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const { audit, ...result } = await this.extendTenantTrialUseCase.execute({
        accessToken,
        tenantId,
        days: payload.days,
        reason: payload.reason,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.tenant.trial_extended',
        entityType: 'tenant',
        entityId: tenantId,
        summary: `Trial extended by ${audit.days} days`,
        metadata: audit,
      });
      return result;
    }, trialRules);
  }

  @Post(':tenantId/trial/convert')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Convert a tenant trial to paid',
    description: 'Marks the trial converted and records the plan the tenant is on. Needs a plan assigned.',
  })
  @ApiOkResponse({ description: 'The trial after the change' })
  @ApiNotFoundResponse({ description: 'Tenant or trial not found' })
  @ApiConflictResponse({ description: 'Already converted, or no plan assigned' })
  async convertTenantTrial(
    @Param('tenantId') tenantId: string,
    @Body(BodyOrDataPipe) payload: ConvertTenantTrialDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const { audit, ...result } = await this.convertTenantTrialUseCase.execute({
        accessToken,
        tenantId,
        reason: payload?.reason,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.tenant.trial_converted',
        entityType: 'tenant',
        entityId: tenantId,
        summary: 'Trial converted to paid',
        metadata: audit,
      });
      return result;
    }, trialRules);
  }
}
