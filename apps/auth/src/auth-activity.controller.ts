import { Body, Post, Headers, Get, Inject, Controller, Query, Req } from '@nestjs/common';
import { resolveClientIp } from '@shared/http';
import {
  ApiForbiddenResponse,
  ApiQuery,
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
} from '@nestjs/swagger';
import { rethrowAs } from '@shared/errors';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { bearerToken } from './billing-controller.support';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { ChangeRoleUseCase, TOKEN_SERVICE, LogoutUseCase } from './contexts/auth/session';
import { Portals, Requires, SignedIn } from '@shared/access';
import { MessageResponse, ActivityLogResponse, ChangeRoleResponse } from './dto/auth.schema';
import { ChangeRoleDto } from './dto/change-role.dto';
import { LogoutDto } from './dto/logout.dto';
import { GetActivityLogUseCase } from './get-activity-log.use-case';
import type { TokenService } from './contexts/auth/session/domain/ports/token-service.port';
import { RecordAuthEventUseCase } from './record-auth-event.use-case';
import { userRules } from './auth.shared';

@ApiTags('Auth')
@Portals('tenant')
@SignedIn()
@Controller()
export class AuthActivityController extends BaseAuthController {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokenService: TokenService,
    @Inject(ChangeRoleUseCase) private readonly changeRoleUseCase: ChangeRoleUseCase,
    @Inject(LogoutUseCase) private readonly logoutUseCase: LogoutUseCase,
    @Inject(GetActivityLogUseCase) private readonly getActivityLogUseCase: GetActivityLogUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(RecordAuthEventUseCase) private readonly recordAuthEventUseCase: RecordAuthEventUseCase,
  ) {
    super(activityLogService);
  }

  /** Change a user's role (enterprise admin only) */

  @Requires('tenant.organization.manage')
  @Post('change-role')
  @ApiOkResponse({ type: ChangeRoleResponse })
  async changeRole(
    @Body(BodyOrDataPipe) payload: ChangeRoleDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = bearerToken(authorization);
    return rethrowAs(async () => {
      const result = await this.changeRoleUseCase.execute({
        targetUserId: payload.targetUserId,
        newRole: payload.newRole,
        accessToken,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'organization.user.role_changed',
        entityType: 'user',
        entityId: payload.targetUserId,
        summary: 'Organization user role changed',
        metadata: { newRole: payload.newRole },
      });
      return result;
    }, userRules);
  }

  /** Logout – invalidate the refresh token (and access token if possible) */

  @Portals('public')
  @Post('logout')
  @ApiOkResponse({ type: MessageResponse })
  async logout(
    @Body(BodyOrDataPipe) payload: LogoutDto,
    @Req() req: { ip?: string },
    @Headers('authorization') authorization?: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    const accessToken = this.extractBearerToken(authorization);
    const actor = accessToken ? this.tokenService.resolveAccessToken(accessToken) : null;
    const result = await this.logoutUseCase.execute({
      refreshToken: payload.refreshToken,
      accessToken: accessToken ?? undefined,
    });
    await this.recordAuthEventUseCase.execute({
      tenantId: actor?.tenantId ?? null,
      userId: actor?.id ?? result.userId ?? null,
      email: actor?.email ?? null,
      eventType: 'logout',
      status: 'success',
      ipAddress: resolveClientIp(req),
      userAgent: userAgent ?? null,
    });
    if (accessToken) {
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'user.logged_out',
        entityType: 'user',
        entityId: result.userId ?? 'self',
        summary: 'User signed out',
      });
    }
    return result;
  }

  /**
   * A hash chain nobody recomputes proves nothing, so the check is exposed
   * rather than left to a one-off script. Read-only, and it reads the whole
   * chain: a partial check cannot tell a removed entry from one never written.
   */

  @Requires('tenant.activity.read')
  @Get('activity-log/verify')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Verify the activity log has not been tampered with',
    description:
      "Recomputes the caller's own tenant chain and reports the first entry that fails.",
  })
  @ApiOkResponse({ description: 'Chain verification result' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to verify activity logs',
  })
  async verifyActivityLog(@Headers('authorization') authorization?: string) {
    const accessToken = bearerToken(authorization);
    const result = await this.withAccessToken(() => this.activityLogService.verifyChainForAccessToken(accessToken));
    return {
      status: true,
      message: result.intact ? 'activity chain intact' : 'activity chain broken',
      data: result,
    };
  }

  @Requires('tenant.activity.read')
  @Get('activity-log')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get tenant activity log',
    description:
      "Returns the persisted cross-service activity log for the caller's tenant.",
  })
  @ApiQuery({ name: 'service', required: false, type: String })
  @ApiQuery({ name: 'entityType', required: false, type: String })
  @ApiQuery({ name: 'entityId', required: false, type: String })
  @ApiQuery({ name: 'action', required: false, type: String })
  @ApiQuery({ name: 'actorId', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ type: ActivityLogResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view activity logs',
  })
  async getActivityLog(
    @Headers('authorization') authorization?: string,
    @Query('service') service?: string,
    @Query('entityType') entityType?: string,
    @Query('entityId') entityId?: string,
    @Query('action') action?: string,
    @Query('actorId') actorId?: string,
    @Query('limit') limit?: string,
  ) {
    const accessToken = bearerToken(authorization);
    return rethrowAs(
      () =>
        this.getActivityLogUseCase.execute(accessToken, {
          service,
          entityType,
          entityId,
          action,
          actorId,
          limit: limit ? parseInt(limit, 10) : undefined,
        }),
      userRules,
    );
  }
}
