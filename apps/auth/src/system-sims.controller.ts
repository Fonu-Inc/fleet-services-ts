import { BadRequestException, Res, Controller, Get, Inject, Headers, StreamableFile, Query } from '@nestjs/common';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiProduces,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import {
  SystemSimSummaryResponse,
  SystemSimCarrierBreakdownResponse,
  SystemSimDataUsageResponse,
  SystemSimsListResponse,
} from './dto/auth.schema';
import { ExportSystemSimsUseCase } from '@auth/sims/application/use-cases/export-system-sims.use-case';
import { GetSystemSimSummaryUseCase } from '@auth/sims/application/use-cases/get-system-sim-summary.use-case';
import { GetSystemSimCarrierBreakdownUseCase } from '@auth/sims/application/use-cases/get-system-sim-carrier-breakdown.use-case';
import { parseSnapshotPeriod } from './system-snapshot-period';
import { GetSystemSimDataUsageUseCase } from '@auth/sims/application/use-cases/get-system-sim-data-usage.use-case';
import { ListSystemSimsUseCase } from '@auth/sims/application/use-cases/list-system-sims.use-case';
import { SIM_ASSIGNMENTS, type SimAssignment } from '@auth/sims/domain/sim.repository';
import { Portals, OnResource } from '@shared/access';

function simAssignment(value: string | undefined): SimAssignment | undefined {
  if (!value) return undefined;
  if (!(SIM_ASSIGNMENTS as readonly string[]).includes(value)) throw new BadRequestException(`assignment must be one of ${SIM_ASSIGNMENTS.join(', ')}`);
  return value as SimAssignment;
}

@ApiTags('System SIMs')
@Portals('admin')
@OnResource('admin.sims')
@Controller('system/sims')
export class SystemSimsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(GetSystemSimSummaryUseCase) private readonly getSystemSimSummaryUseCase: GetSystemSimSummaryUseCase,
    @Inject(GetSystemSimCarrierBreakdownUseCase)
    private readonly getSystemSimCarrierBreakdownUseCase: GetSystemSimCarrierBreakdownUseCase,
    @Inject(GetSystemSimDataUsageUseCase) private readonly getSystemSimDataUsageUseCase: GetSystemSimDataUsageUseCase,
    @Inject(ListSystemSimsUseCase) private readonly listSystemSimsUseCase: ListSystemSimsUseCase,
    @Inject(ExportSystemSimsUseCase) private readonly exportSystemSimsUseCase: ExportSystemSimsUseCase,
  ) {
    super(activityLogService);
  }

  @Get('data-usage')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get SIM data usage per day',
    description: 'Daily SIM data usage (growth between daily snapshots of stored usage), usage so far today and total bundle megabytes bought. Days default 7, max 90.',
  })
  @ApiQuery({ name: 'days', required: false, type: Number })
  @ApiOkResponse({ type: SystemSimDataUsageResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view SIM data usage',
  })
  async getSystemSimDataUsage(
    @Headers('authorization') authorization?: string,
    @Query('days') days?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return this.withAccessToken(() => this.getSystemSimDataUsageUseCase.execute(accessToken, days ? Number(days) : undefined));
  }

  @Get('summary')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get system SIM summary', description: 'Platform-wide SIM metrics.' })
  @ApiOkResponse({ type: SystemSimSummaryResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM summary' })
  async getSystemSimSummary(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.getSystemSimSummaryUseCase.execute(accessToken));
  }

  @Get('by-carrier')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get SIM count per carrier',
    description: 'SIMs per carrier, optionally only those added within the period.',
  })
  @ApiQuery({ name: 'period', required: false, enum: ['7d', '30d', '90d', 'all'], description: 'Only SIMs added in this window; default all' })
  @ApiOkResponse({ type: SystemSimCarrierBreakdownResponse })
  @ApiBadRequestResponse({ description: 'Invalid period' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM summary' })
  async getSystemSimCarrierBreakdown(
    @Headers('authorization') authorization?: string,
    @Query('period') periodParam?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    const period = parseSnapshotPeriod(periodParam);
    if (!period) throw new BadRequestException('period must be one of 7d, 30d, 90d, all');
    return this.withAccessToken(() => this.getSystemSimCarrierBreakdownUseCase.execute(accessToken, period));
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List system SIM inventory', description: 'Platform-wide SIM inventory.' })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'assignment', required: false, enum: SIM_ASSIGNMENTS, description: 'tenant / no_tenant: held by a tenant or not; device / no_device: linked to a device or not' })
  @ApiQuery({ name: 'carrier', required: false, type: String })
  @ApiQuery({ name: 'tenantId', required: false, type: String })
  @ApiQuery({ name: 'deviceIds', required: false, type: String, description: 'Comma-separated device ids, max 100' })
  @ApiQuery({ name: 'page', required: false, type: Number, description: '1-based; with limit enables paging' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Default 25, max 100' })
  @ApiOkResponse({ type: SystemSimsListResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM inventory' })
  async listSystemSims(
    @Headers('authorization') authorization?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('carrier') carrier?: string,
    @Query('tenantId') tenantId?: string,
    @Query('deviceIds') deviceIds?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('assignment') assignment?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    const deviceIdList = deviceIds === undefined ? undefined : deviceIds.split(',').map((id) => id.trim()).filter(Boolean);
    if (deviceIdList && deviceIdList.length > 100) throw new BadRequestException('deviceIds accepts at most 100 ids');
    return this.withAccessToken(() => this.listSystemSimsUseCase.execute(accessToken, {
      search,
      status,
      assignment: simAssignment(assignment),
      carrier,
      tenantId,
      deviceIds: deviceIdList,
      ...this.parsePaging(page, limit),
    }));
  }

  @Get('export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export system SIM inventory', description: 'CSV export of platform SIM inventory.' })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'assignment', required: false, enum: SIM_ASSIGNMENTS })
  @ApiQuery({ name: 'carrier', required: false, type: String })
  @ApiQuery({ name: 'tenantId', required: false, type: String })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV export', schema: { type: 'string', format: 'binary' } })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to export SIM inventory' })
  async exportSystemSims(
    @Headers('authorization') authorization: string | undefined,
    @Query('search') search: string | undefined,
    @Query('status') status: string | undefined,
    @Query('carrier') carrier: string | undefined,
    @Query('tenantId') tenantId: string | undefined,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
    @Query('assignment') assignment?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const exported = await this.exportSystemSimsUseCase.execute(accessToken, { search, status, carrier, tenantId, assignment: simAssignment(assignment) });
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sims.exported',
        entityType: 'sim',
        entityId: 'system-sim-inventory',
        summary: 'Exported system SIM inventory',
      });
      return new StreamableFile(Buffer.from(exported.csv, 'utf8'));
    });
  }

  private parsePaging(page?: string, limit?: string) {
    if (page === undefined && limit === undefined) return {};
    const parsedPage = Math.max(1, Math.floor(Number(page)) || 1);
    const parsedLimit = Math.min(100, Math.max(1, Math.floor(Number(limit)) || 25));
    return { page: parsedPage, limit: parsedLimit };
  }
}
