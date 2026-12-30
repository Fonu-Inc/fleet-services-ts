import {
  Body,
  Controller,
  Get,
  NotFoundException,
  BadRequestException,
  Post,
  Inject,
  Headers,
  Patch,
  UnauthorizedException,
  UseGuards,
  Req,
} from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { ApiErrorResponse } from './dto/api-error.dto';
import { ChangeSystemPasswordUseCase, UserNotFoundError, InvalidSettingsError } from './contexts/auth/session';
import { AuthResponse, SystemHealthResponse, SystemSettingsResponse } from './dto/auth.schema';
import { ChangeSystemPasswordDto } from './dto/change-system-password.dto';
import { ApiAdminLoginResponse } from './dto/login-response.dto';
import { LoginDto } from './dto/login.dto';
import { UpdateSystemSettingsDto } from './dto/update-system-settings.dto';
import { GetSystemHealthUseCase } from './get-system-health.use-case';
import { GetSystemSettingsUseCase } from './get-system-settings.use-case';
import { Portals, OnResource, SignedIn } from '@shared/access';
import { LoginUseCase } from './contexts/auth/session/application/use-cases/login.use-case';
import { IpBlockGuard } from './ip-block.guard';
import { LoginEvents, loginOrigin, type LoginOrigin } from './login-events';
import { LoginRateLimitGuard } from './login-rate-limit.guard';
import { UpdateSystemSettingsUseCase } from './update-system-settings.use-case';
import { UnsupportedPlatformCurrencyError } from './platform-currency.errors';
import { on, rethrowAs } from '@shared/errors';
import { userNotFoundRules } from './system.shared';
import { MinResponseTime } from './min-response-time.interceptor';

@ApiTags('System')
@Portals('admin')
@OnResource('admin.settings')
@Controller('system')
export class SystemController extends BaseAuthController {
  constructor(
    @Inject(LoginUseCase) private readonly loginUseCase: LoginUseCase,
    @Inject(LoginEvents) private readonly loginEvents: LoginEvents,
    @Inject(ChangeSystemPasswordUseCase) private readonly changeSystemPasswordUseCase: ChangeSystemPasswordUseCase,
    @Inject(GetSystemSettingsUseCase) private readonly getSystemSettingsUseCase: GetSystemSettingsUseCase,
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
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.getSystemHealthUseCase.execute(accessToken));
  }

  @Portals('public')
  @Post('login')
  @MinResponseTime()
  @UseGuards(LoginRateLimitGuard, IpBlockGuard)
  @ApiAdminLoginResponse()
  @ApiErrorResponse(403, '"Sign in is not available right now. Please try again later."')
  async systemLogin(
    @Body(BodyOrDataPipe) payload: LoginDto,
    @Req() req: { ip?: string },
    @Headers('user-agent') userAgent?: string,
  ) {
    const origin = loginOrigin(req, userAgent);
    const session = await this.runAuthUseCase(() =>
      this.loginEvents.recordingFailure(origin, payload.email, () => this.loginUseCase.executeForAudience(payload, 'system')),
    );
    return this.signedIn(session, origin);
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
    const accessToken = this.requireAccessToken(authorization);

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
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemSettingsUseCase.execute(accessToken), userNotFoundRules);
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
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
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
    }, [
      ...accessTokenRules,
      on(InvalidSettingsError, (e) => new BadRequestException(e.message)),
      on(UnsupportedPlatformCurrencyError, (e) => new BadRequestException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }
}
