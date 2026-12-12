import {
  ConflictException,
  ForbiddenException,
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
  UnauthorizedException,
  Query,
  UseGuards,
  Delete,
  Req,
} from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
  ApiQuery,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { ApiErrorResponse, CodeAttemptsLimited } from './dto/api-error.dto';
import { CancelSystemAdminInviteUseCase } from './cancel-system-admin-invite.use-case';
import {
  UpdateSystemAdminStatusUseCase,
  EmailTakenError,
  DeleteSystemAdminUseCase,
  ListSystemAdminsUseCase,
  LoginUseCase,
  ChangeSystemPasswordUseCase,
  UserNotFoundError,
  ForbiddenError,
  InvalidSettingsError,
  InviteNotFoundError,
  CreateSystemAdminUseCase,
} from './contexts/auth/session';
import { CreateSystemAdminInviteUseCase, InvalidStaffInviteRoleError } from './create-system-admin-invite.use-case';
import {
  SystemFeatureFlagResponse,
  OrganizationUserResponse,
  AuthResponse,
  SystemFeatureFlagsResponse,
  OrganizationUsersResponse,
  SystemSubscriptionPlansResponse,
  SystemDashboardResponse,
  SystemAdminInvitesResponse,
  RemoveOrganizationUserResponse,
  SystemAdminInviteCancelResponse,
  SystemHealthResponse,
  SystemSettingsResponse,
  SystemAdminInviteResponse,
  ActivityLogResponse,
} from './dto/auth.schema';
import { ChangeSystemPasswordDto } from './dto/change-system-password.dto';
import { CreateSystemAdminInviteDto } from './dto/create-system-admin-invite.dto';
import { CreateSystemAdminDto } from './dto/create-system-admin.dto';
import { ApiAdminLoginResponse, EnrolledSessionResponse } from './dto/login-response.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateOrganizationUserStatusDto } from './dto/update-organization-user-status.dto';
import { UpdateSystemFeatureFlagDto } from './dto/update-system-feature-flag.dto';
import { UpdateSystemSettingsDto } from './dto/update-system-settings.dto';
import { GetSystemActivityLogUseCase } from './get-system-activity-log.use-case';
import { GetSystemDashboardUseCase, parseDashboardRange } from './get-system-dashboard.use-case';
import { GetSystemHealthUseCase } from './get-system-health.use-case';
import { GetSystemSettingsUseCase } from './get-system-settings.use-case';
import { GetSystemSubscriptionPlansUseCase } from './get-system-subscription-plans.use-case';
import { Portals, OnResource, Requires, SignedIn } from '@shared/access';
import {
  UpdateSubscriptionPlanPriceUseCase,
  SubscriptionPlanNotFoundError,
  InvalidSubscriptionPlanPriceError,
} from './update-subscription-plan-price.use-case';
import { UpdateSubscriptionPlanPriceDto } from './dto/subscription-plan.dto';
import { UpdatePlanEntitlementsDto } from './dto/update-plan-entitlements.dto';
import {
  InvalidPlanEntitlementsError,
  PlanEntitlementsNotFoundError,
  UpdatePlanEntitlementsUseCase,
} from './update-plan-entitlements.use-case';
import { ListSystemAdminInvitesUseCase } from './list-system-admin-invites.use-case';
import { ListMisplacedSystemAccountsUseCase } from './list-misplaced-system-accounts.use-case';
import { InvalidChallengeError, TwoFactorLogin, challengeBody } from './two-factor-login.use-case';
import { InvalidTwoFactorCodeError } from './two-factor.use-cases';
import { LoginTwoFactorDto } from './dto/two-factor.dto';
import { ListSystemFeatureFlagsUseCase } from './list-system-feature-flags.use-case';
import { IpBlockGuard } from './ip-block.guard';
import { LoginEvents, loginOrigin, type LoginOrigin } from './login-events';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { ResendSystemAdminInviteUseCase } from './resend-system-admin-invite.use-case';
import { InvalidSystemDeviceProvisioningError } from '@auth/device-catalog/domain/system-device-model.errors';
import { SystemFeatureFlagNotFoundError, UpdateSystemFeatureFlagUseCase } from './update-system-feature-flag.use-case';
import { FEATURE_FLAG_UPDATED_ACTION, FeatureFlagHistoryUseCase } from './feature-flag-history.use-case';
import { UpdateSystemSettingsUseCase } from './update-system-settings.use-case';
import { UnsupportedPlatformCurrencyError } from './platform-currency.errors';

@ApiTags('System')
@Portals('admin')
@OnResource('admin.settings')
@Controller('system')
export class SystemController extends BaseAuthController {
  constructor(
    @Inject(LoginUseCase) private readonly loginUseCase: LoginUseCase,
    @Inject(TwoFactorLogin) private readonly twoFactorLogin: TwoFactorLogin,
    @Inject(LoginEvents) private readonly loginEvents: LoginEvents,
    @Inject(ChangeSystemPasswordUseCase) private readonly changeSystemPasswordUseCase: ChangeSystemPasswordUseCase,
    @Inject(CreateSystemAdminUseCase) private readonly createSystemAdminUseCase: CreateSystemAdminUseCase,
    @Inject(CreateSystemAdminInviteUseCase) private readonly createSystemAdminInviteUseCase: CreateSystemAdminInviteUseCase,
    @Inject(CancelSystemAdminInviteUseCase) private readonly cancelSystemAdminInviteUseCase: CancelSystemAdminInviteUseCase,
    @Inject(ListSystemAdminsUseCase) private readonly listSystemAdminsUseCase: ListSystemAdminsUseCase,
    @Inject(UpdateSystemAdminStatusUseCase) private readonly updateSystemAdminStatusUseCase: UpdateSystemAdminStatusUseCase,
    @Inject(DeleteSystemAdminUseCase) private readonly deleteSystemAdminUseCase: DeleteSystemAdminUseCase,
    @Inject(GetSystemSettingsUseCase) private readonly getSystemSettingsUseCase: GetSystemSettingsUseCase,
    @Inject(GetSystemDashboardUseCase) private readonly getSystemDashboardUseCase: GetSystemDashboardUseCase,
    @Inject(GetSystemSubscriptionPlansUseCase) private readonly getSystemSubscriptionPlansUseCase: GetSystemSubscriptionPlansUseCase,
    @Inject(UpdateSubscriptionPlanPriceUseCase) private readonly updateSubscriptionPlanPriceUseCase: UpdateSubscriptionPlanPriceUseCase,
    @Inject(UpdatePlanEntitlementsUseCase) private readonly updatePlanEntitlementsUseCase: UpdatePlanEntitlementsUseCase,
    @Inject(GetSystemActivityLogUseCase) private readonly getSystemActivityLogUseCase: GetSystemActivityLogUseCase,
    @Inject(ListSystemAdminInvitesUseCase) private readonly listSystemAdminInvitesUseCase: ListSystemAdminInvitesUseCase,
    @Inject(ListMisplacedSystemAccountsUseCase) private readonly listMisplacedSystemAccountsUseCase: ListMisplacedSystemAccountsUseCase,
    @Inject(ListSystemFeatureFlagsUseCase) private readonly listSystemFeatureFlagsUseCase: ListSystemFeatureFlagsUseCase,
    @Inject(ResendSystemAdminInviteUseCase) private readonly resendSystemAdminInviteUseCase: ResendSystemAdminInviteUseCase,
    @Inject(UpdateSystemFeatureFlagUseCase) private readonly updateSystemFeatureFlagUseCase: UpdateSystemFeatureFlagUseCase,
    @Inject(FeatureFlagHistoryUseCase) private readonly featureFlagHistoryUseCase: FeatureFlagHistoryUseCase,
    @Inject(UpdateSystemSettingsUseCase) private readonly updateSystemSettingsUseCase: UpdateSystemSettingsUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(GetSystemHealthUseCase) private readonly getSystemHealthUseCase: GetSystemHealthUseCase,
  ) {
    super(activityLogService);
  }

  @Get('health')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get system-wide service health status' })
  @ApiOkResponse({ type: SystemHealthResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async getSystemHealth(@Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    try {
      return await this.getSystemHealthUseCase.execute(accessToken);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError) throw new ForbiddenException(error.message);
      throw error;
    }
  }

  @Portals('public')
  @Post('login')
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiAdminLoginResponse()
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  async systemLogin(
    @Body(BodyOrDataPipe) payload: LoginDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
  ): Promise<AuthResponse | Record<string, unknown>> {
    const origin = loginOrigin(req, userAgent);
    const started = await this.runAuthUseCase(() =>
      this.loginEvents.recordingFailure(origin, payload.email, () => this.twoFactorLogin.start('system', payload)),
    );
    if (started.kind === 'session') return this.signedIn(started.session, origin);
    return challengeBody(started);
  }

  @Portals('public')
  @Post('login/two-factor')
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiOperation({
    summary: 'Complete admin sign-in with a code',
    description:
      'Takes the challenge from the password step and a code from the authenticator, or a recovery code. On first enrolment it also returns the recovery codes, shown once.',
  })
  @ApiCreatedResponse({ description: 'Signed in', type: EnrolledSessionResponse })
  @ApiErrorResponse(
    401,
    '"That code is not valid", or "This sign-in has expired; start again" for an expired, used, forged or other portal\'s challenge',
  )
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  @CodeAttemptsLimited()
  async systemLoginTwoFactor(
    @Body(BodyOrDataPipe) payload: LoginTwoFactorDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
  ) {
    const origin = loginOrigin(req, userAgent);
    try {
      const { session } = await this.loginEvents.recordingFailure(origin, null, () =>
        this.twoFactorLogin.complete('system', payload.challengeToken, payload.code),
      );
      return await this.signedIn(session, origin);
    } catch (error) {
      this.rethrowCodeCooldown(error);
      if (error instanceof InvalidChallengeError || error instanceof InvalidTwoFactorCodeError) {
        throw new UnauthorizedException(error.message);
      }
      throw error;
    }
  }

  private async signedIn<T extends { user: { id: string; tenantId: string; role: string; email: string } }>(
    result: T,
    origin: LoginOrigin,
  ) {
    await this.loginEvents.succeeded(result.user, origin);
    await this.tryRecordActivity({
      tenantId: result.user.tenantId,
      service: 'auth',
      action:
        result.user.role === 'SUPER_ADMIN'
          ? 'superadmin.logged_in'
          : 'admin.logged_in',
      entityType: 'user',
      entityId: result.user.id,
      summary:
        result.user.role === 'SUPER_ADMIN'
          ? 'Super admin signed in'
          : 'System admin signed in',
      actorId: result.user.id,
      actorRole: result.user.role,
      metadata: { email: result.user.email },
    });
    return result as unknown as AuthResponse;
  }
  /** Exchange a refresh token for a new token pair */

  @SignedIn()
  @Patch('change-password')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change system account password',
    description:
      'Allows a logged-in super admin or system admin to rotate their own password.',
  })
  @ApiOkResponse({ type: AuthResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not a system account' })
  async changeSystemPassword(
    @Body(BodyOrDataPipe) payload: ChangeSystemPasswordDto,
    @Headers('authorization') authorization?: string,
  ): Promise<AuthResponse> {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    const result = await this.runAuthUseCase(() =>
      this.changeSystemPasswordUseCase.execute({
        accessToken,
        currentPassword: payload.currentPassword,
        newPassword: payload.newPassword,
      }),
    );
    await this.tryRecordActivityFromAccessToken(accessToken, {
      service: 'auth',
      action:
        result.user.role === 'SUPER_ADMIN'
          ? 'superadmin.password.changed'
          : 'admin.password.changed',
      entityType: 'user',
      entityId: result.user.id,
      summary: 'System account password changed',
      metadata: { email: result.user.email },
    });
    return result as unknown as AuthResponse;
  }

  @Get('settings')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system settings',
    description:
      'Returns global platform settings for the system admin surface.',
  })
  @ApiOkResponse({ type: SystemSettingsResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view system settings',
  })
  async getSystemSettings(@Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      return await this.getSystemSettingsUseCase.execute(accessToken);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Patch('settings')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update system settings',
    description:
      'Updates the global platform settings used by the system admin surface.',
  })
  @ApiOkResponse({ type: SystemSettingsResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to update system settings',
  })
  @ApiBadRequestResponse({ description: 'Invalid system settings payload' })
  async updateSystemSettings(
    @Body(BodyOrDataPipe) payload: UpdateSystemSettingsDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.updateSystemSettingsUseCase.execute({
        accessToken,
        platformName: payload.platformName,
        supportEmail: payload.supportEmail,
        profile: payload.profile,
        support: payload.support,
        defaults: payload.defaults,
        features: payload.features,
        retention: payload.retention,
        security: payload.security,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.settings.updated',
        entityType: 'system_settings',
        entityId: 'system',
        summary: 'System settings updated',
        // Turning the trail or maintenance off and on is what an auditor looks for first.
        ...(payload.security?.auditLogging === false
          ? { severity: 'critical' as const }
          : payload.features?.maintenanceMode !== undefined ||
              payload.features?.allowNewTenantRegistration !== undefined
            ? { severity: 'high' as const }
            : {}),
        metadata: {
          updatedSections: {
            platformName: payload.platformName !== undefined,
            supportEmail: payload.supportEmail !== undefined,
            defaults: Boolean(payload.defaults),
            features: Boolean(payload.features),
            retention: Boolean(payload.retention),
            security: Boolean(payload.security),
          },
        },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (
        error instanceof InvalidSettingsError ||
        error instanceof UnsupportedPlatformCurrencyError
      )
        throw new BadRequestException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  /** Decode the bearer token and return the authenticated user's claims */

  @Requires('admin.staff.manage')
  @Post('admins')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Create system admin',
    description:
      'Allows the single super admin to create additional system admin accounts using the shared system admin endpoint surface.',
  })
  @ApiCreatedResponse({ type: OrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to create admin accounts',
  })
  @ApiConflictResponse({
    description: 'An account with this email already exists',
  })
  async createSystemAdmin(
    @Body(BodyOrDataPipe) payload: CreateSystemAdminDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.createSystemAdminUseCase.execute({
        accessToken,
        fullName: payload.fullName,
        email: payload.email,
        password: payload.password,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.created',
        entityType: 'user',
        entityId: result.user.userId,
        summary: 'System admin account created',
        metadata: { email: result.user.email },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof InvalidSystemDeviceProvisioningError)
        throw new BadRequestException(error.message);
      if (error instanceof EmailTakenError)
        throw new ConflictException(error.message);
      throw error;
    }
  }

  /** System admin or super admin creates a tenant onboarding record and bootstrap invite */

  @Requires('admin.staff.read')
  @Get('admins')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system admins',
    description:
      'Returns all system admin accounts through the shared system admin endpoint surface.',
  })
  @ApiOkResponse({ type: OrganizationUsersResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view admin accounts',
  })
  async listSystemAdmins(@Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      return await this.listSystemAdminsUseCase.execute(accessToken);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  /** Super admin suspends or reactivates a system admin account */

  @Requires('admin.staff.manage')
  @Patch('admins/:userId/status')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update system admin account status',
    description:
      'Allows the super admin to suspend or reactivate another system admin account through the shared system admin endpoint surface.',
  })
  @ApiOkResponse({ type: OrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to change admin account status',
  })
  @ApiNotFoundResponse({ description: 'Admin account not found' })
  async updateSystemAdminStatus(
    @Param('userId') userId: string,
    @Body(BodyOrDataPipe) payload: UpdateOrganizationUserStatusDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.updateSystemAdminStatusUseCase.execute({
        accessToken,
        targetUserId: userId,
        accountStatus: payload.accountStatus,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action:
          payload.accountStatus === 'disabled'
            ? 'system.admin.disabled'
            : 'system.admin.reactivated',
        entityType: 'user',
        entityId: userId,
        summary:
          payload.accountStatus === 'disabled'
            ? 'System admin account suspended'
            : 'System admin account reactivated',
        metadata: {
          email: result.user.email,
          accountStatus: payload.accountStatus,
        },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  /** Super admin permanently deletes a system admin account */

  @Requires('admin.staff.manage')
  @Delete('admins/:userId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Delete system admin',
    description:
      'Allows the super admin to permanently delete another system admin account through the shared system admin endpoint surface.',
  })
  @ApiOkResponse({ type: RemoveOrganizationUserResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to delete admin accounts',
  })
  @ApiNotFoundResponse({ description: 'Admin account not found' })
  async deleteSystemAdmin(
    @Param('userId') userId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.deleteSystemAdminUseCase.execute({
        accessToken,
        targetUserId: userId,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.deleted',
        entityType: 'user',
        entityId: userId,
        summary: 'System admin account deleted',
        metadata: {
          email: result.email,
          deleted: true,
        },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Requires('admin.staff.read')
  @Get('admin-invites')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system admin invites',
    description:
      'Returns active pending system admin invites for the super admin surface.',
  })
  @ApiOkResponse({ type: SystemAdminInvitesResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view system admin invites',
  })
  async listSystemAdminInvites(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      return await this.listSystemAdminInvitesUseCase.execute(accessToken);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Requires('admin.governance.read')
  @Get('misplaced-system-accounts')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system-role accounts outside the system tenant',
    description:
      'Accounts holding a system role inside a customer tenant, for governance review. Nothing is changed.',
  })
  @ApiOkResponse({ description: 'Accounts returned' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not a system admin' })
  async listMisplacedSystemAccounts(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      return await this.listMisplacedSystemAccountsUseCase.execute(accessToken);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Requires('admin.staff.manage')
  @Post('admin-invites')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Create system admin invite',
    description:
      'Creates and sends a pending invite for a new system admin account.',
  })
  @ApiCreatedResponse({ type: SystemAdminInviteResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to invite system admins',
  })
  @ApiConflictResponse({
    description: 'An account or pending invite with this email already exists',
  })
  async createSystemAdminInvite(
    @Body(BodyOrDataPipe) payload: CreateSystemAdminInviteDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.createSystemAdminInviteUseCase.execute({
        accessToken,
        email: payload.email,
        role: payload.role,
        fullName: payload.fullName,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.invited',
        entityType: 'invite',
        entityId: result.data.id,
        summary: 'System admin invitation sent',
        metadata: {
          email: result.data.email,
          role: result.data.role,
        },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof EmailTakenError)
        throw new ConflictException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof InvalidStaffInviteRoleError)
        throw new BadRequestException(error.message);
      throw error;
    }
  }

  @Requires('admin.staff.manage')
  @Post('admin-invites/:inviteId/resend')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Resend system admin invite',
    description:
      'Resends a pending system admin invite and rotates the invite token.',
  })
  @ApiOkResponse({ type: SystemAdminInviteResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to resend system admin invites',
  })
  @ApiNotFoundResponse({ description: 'System admin invite not found' })
  async resendSystemAdminInvite(
    @Param('inviteId') inviteId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.resendSystemAdminInviteUseCase.execute({
        accessToken,
        inviteId,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.invite.resent',
        entityType: 'invite',
        entityId: inviteId,
        summary: 'System admin invitation resent',
        metadata: {
          email: result.data.email,
          role: result.data.role,
        },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof InviteNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Requires('admin.staff.manage')
  @Delete('admin-invites/:inviteId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cancel system admin invite',
    description:
      'Cancels a pending system admin invite so the recipient can no longer join using that link.',
  })
  @ApiOkResponse({ type: SystemAdminInviteCancelResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to cancel system admin invites',
  })
  @ApiNotFoundResponse({ description: 'System admin invite not found' })
  async cancelSystemAdminInvite(
    @Param('inviteId') inviteId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const result = await this.cancelSystemAdminInviteUseCase.execute(
        accessToken,
        inviteId,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.admin.invite.cancelled',
        entityType: 'invite',
        entityId: inviteId,
        summary: 'System admin invitation cancelled',
        metadata: {
          email: result.data.email,
        },
      });
      return result;
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof InviteNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  /** Resend a pending invite to a user who has not accepted yet */

  @Requires('admin.audit.read')
  @Get('activity-log')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system activity log',
    description:
      'Returns the persisted activity log for the system admin surface only.',
  })
  @ApiQuery({ name: 'service', required: false, type: String })
  @ApiQuery({ name: 'entityType', required: false, type: String })
  @ApiQuery({ name: 'entityId', required: false, type: String })
  @ApiQuery({ name: 'action', required: false, type: String })
  @ApiQuery({ name: 'actorId', required: false, type: String })
  @ApiQuery({ name: 'from', required: false, type: String, description: 'ISO date-time, inclusive' })
  @ApiQuery({ name: 'to', required: false, type: String, description: 'ISO date-time, inclusive' })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ type: ActivityLogResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view system activity logs',
  })
  async getSystemActivityLog(
    @Headers('authorization') authorization?: string,
    @Query('service') service?: string,
    @Query('entityType') entityType?: string,
    @Query('entityId') entityId?: string,
    @Query('action') action?: string,
    @Query('actorId') actorId?: string,
    @Query('limit') limit?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    const fromDate = from ? new Date(from) : undefined;
    const toDate = to ? new Date(to) : undefined;
    if ((fromDate && Number.isNaN(fromDate.getTime())) || (toDate && Number.isNaN(toDate.getTime()))) {
      throw new BadRequestException('from and to must be ISO dates');
    }

    try {
      return await this.getSystemActivityLogUseCase.execute(accessToken, {
        service,
        entityType,
        entityId,
        action,
        actorId,
        from: fromDate,
        to: toDate,
        limit: limit ? parseInt(limit, 10) : undefined,
      });
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Requires('admin.dashboard.read')
  @Get('dashboard')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system dashboard',
    description:
      'Returns system-wide dashboard metrics for super admin and system admin users.',
  })
  @ApiOkResponse({ type: SystemDashboardResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view the system dashboard',
  })
  @ApiQuery({ name: 'from', required: false, description: 'ISO start of the report period; send with to' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO end of the report period; send with from' })
  async getSystemDashboard(
    @Headers('authorization') authorization?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    let range: ReturnType<typeof parseDashboardRange>;
    try {
      range = parseDashboardRange(from, to);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }

    try {
      return await this.getSystemDashboardUseCase.execute(accessToken, range);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Requires('admin.plans.read')
  @Get('subscription-plans')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system subscription plans',
    description:
      'Returns the hardcoded subscription plan catalog used by the system admin and super admin tenant onboarding flow.',
  })
  @ApiOkResponse({ type: SystemSubscriptionPlansResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view subscription plans',
  })
  async getSystemSubscriptionPlans(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      return await this.getSystemSubscriptionPlansUseCase.execute(accessToken);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }

  @Requires('admin.plans.manage')
  @Patch('subscription-plans/:id')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update a subscription plan\'s price',
    description:
      'Changes the plan\'s listed monthly and/or yearly-equivalent NGN price. Applies immediately to every subscriber — nothing on the platform yet locks in the price an existing subscriber was sold at.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to change subscription plan pricing' })
  @ApiNotFoundResponse({ description: 'Plan not found' })
  async updateSubscriptionPlanPrice(
    @Param('id') id: string,
    @Body(BodyOrDataPipe) payload: UpdateSubscriptionPlanPriceDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const data = await this.updateSubscriptionPlanPriceUseCase.execute({
        accessToken,
        planId: id,
        monthlyPriceNgn: payload.monthlyPriceNgn,
        yearlyMonthlyEquivalentNgn: payload.yearlyMonthlyEquivalentNgn,
      });
      return { status: true, message: 'success', data };
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError) throw new ForbiddenException(error.message);
      if (error instanceof SubscriptionPlanNotFoundError) throw new NotFoundException(error.message);
      if (error instanceof InvalidSubscriptionPlanPriceError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  @Requires('admin.plans.manage')
  @Patch('subscription-plans/:id/entitlements')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a subscription plan entitlements policy' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to change plan entitlements' })
  @ApiBadRequestResponse({ description: 'Invalid quota, feature, allowance, or policy value' })
  @ApiNotFoundResponse({ description: 'Plan or plan entitlements not found' })
  async updateSubscriptionPlanEntitlements(
    @Param('id') id: string,
    @Body(BodyOrDataPipe) payload: UpdatePlanEntitlementsDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      const data = await this.updatePlanEntitlementsUseCase.execute({
        accessToken,
        planId: id,
        patch: payload,
      });
      return { status: true, message: 'success', data };
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError) throw new ForbiddenException(error.message);
      if (error instanceof PlanEntitlementsNotFoundError) throw new NotFoundException(error.message);
      if (error instanceof InvalidPlanEntitlementsError) throw new BadRequestException(error.message);
      throw error;
    }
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
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
      return await this.listSystemFeatureFlagsUseCase.execute(accessToken);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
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
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    try {
      return await this.featureFlagHistoryUseCase.execute(accessToken, limit ? Number.parseInt(limit, 10) || 50 : 50);
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError) throw new ForbiddenException(error.message);
      if (error instanceof UserNotFoundError) throw new NotFoundException(error.message);
      throw error;
    }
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
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');

    try {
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
    } catch (error) {
      this.rethrowInvalidAccessToken(error);
      if (error instanceof ForbiddenError)
        throw new ForbiddenException(error.message);
      if (error instanceof SystemFeatureFlagNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof UserNotFoundError)
        throw new NotFoundException(error.message);
      throw error;
    }
  }
}
