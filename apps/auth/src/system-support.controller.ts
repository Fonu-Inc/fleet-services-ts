import { Controller, Get, Inject, Headers } from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { SystemSupportDashboardResponse, SystemEscalatedTicketsResponse } from './dto/auth.schema';
import { GetSystemSupportDashboardUseCase } from './contexts/support/application/use-cases/get-system-support-dashboard.use-case';
import { ListSystemEscalatedTicketsUseCase } from './contexts/support/application/use-cases/list-system-escalated-tickets.use-case';
import { Portals, OnResource } from '@shared/access';

@ApiTags('System Support')
@Portals('admin')
@OnResource('admin.support')
@Controller('system/support')
export class SystemSupportController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(GetSystemSupportDashboardUseCase) private readonly getSystemSupportDashboardUseCase: GetSystemSupportDashboardUseCase,
    @Inject(ListSystemEscalatedTicketsUseCase) private readonly listSystemEscalatedTicketsUseCase: ListSystemEscalatedTicketsUseCase,
  ) {
    super(activityLogService);
  }

  @Get('dashboard')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Support dashboard stats' })
  @ApiOkResponse({ type: SystemSupportDashboardResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async getSystemSupportDashboard(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.getSystemSupportDashboardUseCase.execute(accessToken));
  }

  @Get('escalated')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List escalated tickets grouped by escalation party' })
  @ApiOkResponse({ type: SystemEscalatedTicketsResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async listSystemEscalatedTickets(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.listSystemEscalatedTicketsUseCase.execute(accessToken));
  }
}
