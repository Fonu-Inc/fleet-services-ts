import { Controller, Get, BadRequestException, Inject, Headers, Query } from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { SystemDashboardResponse, ActivityLogResponse } from './dto/auth.schema';
import { GetSystemActivityLogUseCase } from './get-system-activity-log.use-case';
import { GetSystemDashboardUseCase, parseDashboardRange } from './get-system-dashboard.use-case';
import { Portals, OnResource, Requires } from '@shared/access';
import { errorMessage, rethrowAs } from '@shared/errors';
import { userNotFoundRules } from './system.shared';

@ApiTags('System')
@Portals('admin')
@OnResource('admin.settings')
@Controller('system')
export class SystemActivityController extends BaseAuthController {
  constructor(
    @Inject(GetSystemDashboardUseCase) private readonly getSystemDashboardUseCase: GetSystemDashboardUseCase,
    @Inject(GetSystemActivityLogUseCase) private readonly getSystemActivityLogUseCase: GetSystemActivityLogUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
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
    const accessToken = this.requireAccessToken(authorization);
    const fromDate = from ? new Date(from) : undefined;
    const toDate = to ? new Date(to) : undefined;
    if ((fromDate && Number.isNaN(fromDate.getTime())) || (toDate && Number.isNaN(toDate.getTime()))) {
      throw new BadRequestException('from and to must be ISO dates');
    }

    return rethrowAs(() => this.getSystemActivityLogUseCase.execute(accessToken, {
      service,
      entityType,
      entityId,
      action,
      actorId,
      from: fromDate,
      to: toDate,
      limit: limit ? parseInt(limit, 10) : undefined,
    }), userNotFoundRules);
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
    const accessToken = this.requireAccessToken(authorization);

    let range: ReturnType<typeof parseDashboardRange>;
    try {
      range = parseDashboardRange(from, to);
    } catch (error) {
      throw new BadRequestException(errorMessage(error));
    }

    return rethrowAs(() => this.getSystemDashboardUseCase.execute(accessToken, range), userNotFoundRules);
  }
}
