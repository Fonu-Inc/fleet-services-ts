import {
  ConflictException,
  Res,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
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
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { SimRequestAlreadyProcessedError, SimRequestNotFoundError, ApproveSystemSimRequestUseCase } from '@auth/sims/application/use-cases/approve-system-sim-request.use-case';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import {
  SystemSimRequestsSummaryResponse,
  SystemSimRequestActionResponse,
  SystemSimRequestsListResponse,
} from './dto/auth.schema';
import { RejectSimRequestDto } from './dto/system-sim.dto';
import { ExportSystemSimRequestsUseCase } from '@auth/sims/application/use-cases/export-system-sim-requests.use-case';
import { GetSystemSimRequestsSummaryUseCase } from '@auth/sims/application/use-cases/get-system-sim-requests-summary.use-case';
import { ListSystemSimRequestsUseCase } from '@auth/sims/application/use-cases/list-system-sim-requests.use-case';
import { RejectSystemSimRequestUseCase } from '@auth/sims/application/use-cases/reject-system-sim-request.use-case';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

const simRequestNotFoundRules = [
  ...accessTokenRules,
  on(SimRequestNotFoundError, (e) => new NotFoundException(e.message)),
  on(SimRequestAlreadyProcessedError, (e) => new ConflictException(e.message)),
];

@ApiTags('System SIMs')
@Portals('admin')
@OnResource('admin.sims')
@Controller('system/sims')
export class SystemSimRequestsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(ListSystemSimRequestsUseCase) private readonly listSystemSimRequestsUseCase: ListSystemSimRequestsUseCase,
    @Inject(GetSystemSimRequestsSummaryUseCase) private readonly getSystemSimRequestsSummaryUseCase: GetSystemSimRequestsSummaryUseCase,
    @Inject(ExportSystemSimRequestsUseCase) private readonly exportSystemSimRequestsUseCase: ExportSystemSimRequestsUseCase,
    @Inject(ApproveSystemSimRequestUseCase) private readonly approveSystemSimRequestUseCase: ApproveSystemSimRequestUseCase,
    @Inject(RejectSystemSimRequestUseCase) private readonly rejectSystemSimRequestUseCase: RejectSystemSimRequestUseCase,
  ) {
    super(activityLogService);
  }

  @Get('requests')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List SIM provisioning requests', description: 'Approval queue for tenant SIM requests.' })
  @ApiQuery({ name: 'status', required: false, enum: ['pending', 'approved', 'rejected'] })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'organisation', required: false, type: String, description: 'Tenant id or name' })
  @ApiQuery({ name: 'carrier', required: false, type: String, description: 'Preferred operator' })
  @ApiQuery({ name: 'useCase', required: false, type: String })
  @ApiOkResponse({ type: SystemSimRequestsListResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM requests' })
  async listSystemSimRequests(
    @Headers('authorization') authorization?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('organisation') organisation?: string,
    @Query('carrier') carrier?: string,
    @Query('useCase') useCase?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.listSystemSimRequestsUseCase.execute(accessToken, {
      status,
      search,
      organisation,
      carrier,
      useCase,
    }));
  }

  @Get('requests/summary')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'SIM approval queue summary', description: 'Counts for the SIM provisioning approval queue cards.' })
  @ApiOkResponse({ type: SystemSimRequestsSummaryResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM requests' })
  async getSystemSimRequestsSummary(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.getSystemSimRequestsSummaryUseCase.execute(accessToken));
  }

  @Get('requests/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export SIM provisioning requests', description: 'CSV export of the SIM approval queue.' })
  @ApiQuery({ name: 'status', required: false, enum: ['pending', 'approved', 'rejected'] })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'organisation', required: false, type: String })
  @ApiQuery({ name: 'carrier', required: false, type: String })
  @ApiQuery({ name: 'useCase', required: false, type: String })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV export', schema: { type: 'string', format: 'binary' } })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to export SIM requests' })
  async exportSystemSimRequests(
    @Headers('authorization') authorization: string | undefined,
    @Query('status') status: string | undefined,
    @Query('search') search: string | undefined,
    @Query('organisation') organisation: string | undefined,
    @Query('carrier') carrier: string | undefined,
    @Query('useCase') useCase: string | undefined,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const exported = await this.exportSystemSimRequestsUseCase.execute(accessToken, {
        status,
        search,
        organisation,
        carrier,
        useCase,
      });
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return new StreamableFile(Buffer.from(exported.csv, 'utf8'));
    });
  }

  @Post('requests/:requestId/approve')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Approve SIM provisioning request', description: 'Approves a pending request and queues an activation batch.' })
  @ApiOkResponse({ type: SystemSimRequestActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to approve SIM requests' })
  @ApiNotFoundResponse({ description: 'SIM request not found' })
  @ApiConflictResponse({ description: 'SIM request already processed' })
  async approveSystemSimRequest(
    @Param('requestId') requestId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.approveSystemSimRequestUseCase.execute(accessToken, requestId);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sim_request.approved',
        entityType: 'sim_request',
        entityId: requestId,
        summary: 'SIM provisioning request approved',
        metadata: { batchId: result.data.batchId },
      });
      return result;
    }, simRequestNotFoundRules);
  }

  @Post('requests/:requestId/reject')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reject SIM provisioning request', description: 'Rejects a pending request with a reason.' })
  @ApiOkResponse({ type: SystemSimRequestActionResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to reject SIM requests' })
  @ApiNotFoundResponse({ description: 'SIM request not found' })
  @ApiConflictResponse({ description: 'SIM request already processed' })
  @ApiBadRequestResponse({ description: 'Missing rejection reason' })
  async rejectSystemSimRequest(
    @Param('requestId') requestId: string,
    @Body(BodyOrDataPipe) payload: RejectSimRequestDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.rejectSystemSimRequestUseCase.execute(accessToken, requestId, payload.reason);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sim_request.rejected',
        entityType: 'sim_request',
        entityId: requestId,
        summary: 'SIM provisioning request rejected',
        metadata: { reason: payload.reason },
      });
      return result;
    }, simRequestNotFoundRules);
  }
}
