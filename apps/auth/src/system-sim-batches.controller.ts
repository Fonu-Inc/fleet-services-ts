import {
  ConflictException,
  Res,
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
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import {
  SimBatchRetryResponse,
  SystemSimBatchesSummaryResponse,
  SystemSimBatchDetailResponse,
  SystemSimBatchesListResponse,
} from './dto/auth.schema';
import { normalizeBatchStatus } from '@auth/sims/domain/sim-activation-batch.repository';
import { ExportSystemSimBatchesUseCase } from '@auth/sims/application/use-cases/export-system-sim-batches.use-case';
import { GetSystemSimBatchDetailUseCase } from '@auth/sims/application/use-cases/get-system-sim-batch-detail.use-case';
import { GetSystemSimBatchesSummaryUseCase } from '@auth/sims/application/use-cases/get-system-sim-batches-summary.use-case';
import { ListSystemSimBatchesUseCase } from '@auth/sims/application/use-cases/list-system-sim-batches.use-case';
import { SimBatchNotFoundError, RetrySystemSimBatchUseCase, SimBatchNotRetryableError } from '@auth/sims/application/use-cases/retry-system-sim-batch.use-case';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

@ApiTags('System SIMs')
@Portals('admin')
@OnResource('admin.sims')
@Controller('system/sims')
export class SystemSimBatchesController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(ListSystemSimBatchesUseCase) private readonly listSystemSimBatchesUseCase: ListSystemSimBatchesUseCase,
    @Inject(GetSystemSimBatchesSummaryUseCase) private readonly getSystemSimBatchesSummaryUseCase: GetSystemSimBatchesSummaryUseCase,
    @Inject(GetSystemSimBatchDetailUseCase) private readonly getSystemSimBatchDetailUseCase: GetSystemSimBatchDetailUseCase,
    @Inject(ExportSystemSimBatchesUseCase) private readonly exportSystemSimBatchesUseCase: ExportSystemSimBatchesUseCase,
    @Inject(RetrySystemSimBatchUseCase) private readonly retrySystemSimBatchUseCase: RetrySystemSimBatchUseCase,
  ) {
    super(activityLogService);
  }

  @Get('batches')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List SIM activation batches', description: 'Monitor batch activation progress.' })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'operator', required: false, type: String })
  @ApiQuery({ name: 'mode', required: false, enum: ['single', 'bulk'] })
  @ApiOkResponse({ type: SystemSimBatchesListResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM batches' })
  async listSystemSimBatches(
    @Headers('authorization') authorization?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('operator') operator?: string,
    @Query('mode') mode?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.listSystemSimBatchesUseCase.execute(accessToken, { status: normalizeBatchStatus(status), search, operator, mode }));
  }

  @Get('batches/summary')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'SIM activation batches summary', description: 'Counts for the batch activation overview cards.' })
  @ApiOkResponse({ type: SystemSimBatchesSummaryResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM batches' })
  async getSystemSimBatchesSummary(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(() => this.getSystemSimBatchesSummaryUseCase.execute(accessToken));
  }

  @Get('batches/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export SIM activation batches', description: 'CSV export of activation batches.' })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'operator', required: false, type: String })
  @ApiQuery({ name: 'mode', required: false, enum: ['single', 'bulk'] })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV export', schema: { type: 'string', format: 'binary' } })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to export SIM batches' })
  async exportSystemSimBatches(
    @Headers('authorization') authorization: string | undefined,
    @Query('status') status: string | undefined,
    @Query('search') search: string | undefined,
    @Query('operator') operator: string | undefined,
    @Query('mode') mode: string | undefined,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const exported = await this.exportSystemSimBatchesUseCase.execute(accessToken, { status: normalizeBatchStatus(status), search, operator, mode });
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return new StreamableFile(Buffer.from(exported.csv, 'utf8'));
    });
  }

  @Get('batches/:batchId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get SIM activation batch detail' })
  @ApiOkResponse({ type: SystemSimBatchDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM batches' })
  @ApiNotFoundResponse({ description: 'SIM batch not found' })
  async getSystemSimBatchDetail(
    @Param('batchId') batchId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(() => this.getSystemSimBatchDetailUseCase.execute(accessToken, batchId), [
      ...accessTokenRules,
      on(SimBatchNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }

  @Post('batches/:batchId/retry')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Retry SIM activation batch', description: 'Re-queues a failed or partially completed batch.' })
  @ApiOkResponse({ type: SimBatchRetryResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to retry SIM batches' })
  @ApiNotFoundResponse({ description: 'SIM batch not found' })
  @ApiConflictResponse({ description: 'SIM batch cannot be retried in its current state' })
  async retrySystemSimBatch(
    @Param('batchId') batchId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.retrySystemSimBatchUseCase.execute(accessToken, batchId);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sim_batch.retried',
        entityType: 'sim_batch',
        entityId: batchId,
        summary: 'SIM activation batch queued for retry',
      });
      return result;
    }, [
      ...accessTokenRules,
      on(SimBatchNotFoundError, (e) => new NotFoundException(e.message)),
      on(SimBatchNotRetryableError, (e) => new ConflictException(e.message)),
    ]);
  }
}
