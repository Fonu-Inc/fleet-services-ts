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
  Patch,
  Delete,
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
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import {
  SystemSimDetailResponse,
  SystemSimImportResponse,
  SystemSimBulkStatusResponse,
  SystemSimDeleteResponse,
} from './dto/auth.schema';
import {
  BulkSystemSimStatusDto,
  CreateSystemSimDto,
  ImportSystemSimsDto,
  UpdateSystemSimDto,
  RecordSimReadingsDto,
  SuspendSystemSimDto,
  ReassignSystemSimDto,
} from './dto/system-sim.dto';
import { BulkSystemSimStatusUseCase, SimStatusNotAllowedError } from '@auth/sims/application/use-cases/bulk-system-sim-status.use-case';
import { CreateSystemSimUseCase } from '@auth/sims/application/use-cases/create-system-sim.use-case';
import { DeleteSystemSimUseCase } from '@auth/sims/application/use-cases/delete-system-sim.use-case';
import { ImportSystemSimsUseCase } from '@auth/sims/application/use-cases/import-system-sims.use-case';
import { simStatusVerb } from '@auth/sims/domain/sim-status-action';
import { DuplicateSimIccidError, SimInUseError } from '@auth/sims/domain/system-sim-input';
import { GetSystemSimImportTemplateUseCase } from '@auth/sims/application/use-cases/get-system-sim-import-template.use-case';
import { GetSystemSimDetailUseCase, SimNotFoundError } from '@auth/sims/application/use-cases/get-system-sim-detail.use-case';
import { ReassignSystemSimUseCase } from '@auth/sims/application/use-cases/reassign-system-sim.use-case';
import { SuspendSystemSimUseCase } from '@auth/sims/application/use-cases/suspend-system-sim.use-case';
import { UpdateSystemSimUseCase } from '@auth/sims/application/use-cases/update-system-sim.use-case';
import { RecordSimReadingsUseCase } from '@auth/sims/application/use-cases/record-sim-readings.use-case';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

const simNotFoundRules = [
  ...accessTokenRules,
  on(SimNotFoundError, (e) => new NotFoundException(e.message)),
];

const simRules = [
  ...accessTokenRules,
  on(SimNotFoundError, (e) => new NotFoundException(e.message)),
  on(DuplicateSimIccidError, (e) => new ConflictException(e.message)),
  on(SimInUseError, (e) => new ConflictException(e.message)),
  on(SimStatusNotAllowedError, (e) => new ConflictException(e.message)),
];

@ApiTags('System SIMs')
@Portals('admin')
@OnResource('admin.sims')
@Controller('system/sims')
export class SystemSimManagementController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(GetSystemSimDetailUseCase) private readonly getSystemSimDetailUseCase: GetSystemSimDetailUseCase,
    @Inject(UpdateSystemSimUseCase) private readonly updateSystemSimUseCase: UpdateSystemSimUseCase,
    @Inject(RecordSimReadingsUseCase) private readonly recordSimReadingsUseCase: RecordSimReadingsUseCase,
    @Inject(ReassignSystemSimUseCase) private readonly reassignSystemSimUseCase: ReassignSystemSimUseCase,
    @Inject(SuspendSystemSimUseCase) private readonly suspendSystemSimUseCase: SuspendSystemSimUseCase,
    @Inject(CreateSystemSimUseCase) private readonly createSystemSimUseCase: CreateSystemSimUseCase,
    @Inject(ImportSystemSimsUseCase) private readonly importSystemSimsUseCase: ImportSystemSimsUseCase,
    @Inject(DeleteSystemSimUseCase) private readonly deleteSystemSimUseCase: DeleteSystemSimUseCase,
    @Inject(BulkSystemSimStatusUseCase) private readonly bulkSystemSimStatusUseCase: BulkSystemSimStatusUseCase,
    @Inject(GetSystemSimImportTemplateUseCase) private readonly getSystemSimImportTemplateUseCase: GetSystemSimImportTemplateUseCase,
  ) {
    super(activityLogService);
  }

  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Register SIM', description: 'Adds one unassigned SIM to the platform inventory.' })
  @ApiOkResponse({ type: SystemSimDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to register SIMs' })
  @ApiBadRequestResponse({ description: 'Invalid SIM details' })
  @ApiConflictResponse({ description: 'ICCID already exists' })
  async createSystemSim(
    @Body(BodyOrDataPipe) payload: CreateSystemSimDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.createSystemSimUseCase.execute(accessToken, payload);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sim.created',
        entityType: 'sim',
        entityId: result.data.id,
        summary: 'SIM registered',
        metadata: { iccid: result.data.iccid, carrier: result.data.carrier },
      });
      return result;
    }, simRules);
  }

  @Get('import/template')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Download the SIM import CSV template', description: 'Header row plus one sample row, in the columns POST /system/sims/import takes.' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV template', schema: { type: 'string', format: 'binary' } })
  async getSystemSimImportTemplate(
    @Headers('authorization') authorization: string | undefined,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const { csv, filename } = await this.getSystemSimImportTemplateUseCase.execute(accessToken);
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return new StreamableFile(Buffer.from(csv, 'utf8'));
    });
  }

  @Post('import')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Import SIMs',
    description: 'Adds up to 1000 unassigned SIMs. Existing ICCIDs are skipped; every row gets its own outcome.',
  })
  @ApiOkResponse({ type: SystemSimImportResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to import SIMs' })
  @ApiBadRequestResponse({ description: 'Invalid import payload' })
  async importSystemSims(
    @Body(BodyOrDataPipe) payload: ImportSystemSimsDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.importSystemSimsUseCase.execute(accessToken, payload.rows);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sims.imported',
        entityType: 'sim',
        entityId: 'system-sim-inventory',
        summary: result.message,
        metadata: {
          imported: result.data.imported,
          skipped: result.data.skipped,
          failed: result.data.failed,
        },
      });
      return result;
    }, simRules);
  }

  @Post('bulk-status')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Activate, suspend or reinstate several SIMs',
    description:
      'Changes status in our system only. The mobile network is not told. Every SIM gets its own outcome.',
  })
  @ApiOkResponse({ type: SystemSimBulkStatusResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to change SIM status' })
  @ApiBadRequestResponse({ description: 'Invalid bulk status payload' })
  async bulkSystemSimStatus(
    @Body(BodyOrDataPipe) payload: BulkSystemSimStatusDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.bulkSystemSimStatusUseCase.execute(accessToken, payload.ids, payload.action);
      for (const item of result.data.results.filter((r) => r.outcome === 'changed')) {
        await this.recordStatusChange(accessToken, item.id, payload.action, { bulk: true, iccid: item.iccid });
      }
      return result;
    }, simRules);
  }

  // Declared AFTER every literal system/sims/* route so :simId cannot swallow
  // `summary`, `export`, `requests`, or `batches`.

  @Get(':simId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get SIM detail' })
  @ApiOkResponse({ type: SystemSimDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view SIM inventory' })
  @ApiNotFoundResponse({ description: 'SIM not found' })
  async getSystemSimDetail(
    @Param('simId') simId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(() => this.getSystemSimDetailUseCase.execute(accessToken, simId), simNotFoundRules);
  }

  @Post('readings')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Record SIM readings',
    description: 'Data usage, signal, network type, roaming and last activity per ICCID, from a carrier feed or an operator upload. Readings older than the stored one are skipped.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to record SIM readings' })
  @ApiBadRequestResponse({ description: 'Invalid readings payload' })
  async recordSimReadings(
    @Body(BodyOrDataPipe) payload: RecordSimReadingsDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const result = await this.recordSimReadingsUseCase.execute(accessToken, payload.readings);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sims.readings_recorded',
        entityType: 'sim',
        entityId: 'system-sim-inventory',
        summary: `Recorded readings for ${result.data.updated} SIMs`,
      });
      return result;
    });
  }

  @Patch(':simId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update SIM', description: 'Edit ICCID, phone number, IMSI, carrier, plan, or data/SMS limits.' })
  @ApiConflictResponse({ description: 'ICCID already exists' })
  @ApiOkResponse({ type: SystemSimDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to update SIMs' })
  @ApiNotFoundResponse({ description: 'SIM not found' })
  @ApiBadRequestResponse({ description: 'Invalid SIM update payload' })
  async updateSystemSim(
    @Param('simId') simId: string,
    @Body(BodyOrDataPipe) payload: UpdateSystemSimDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.updateSystemSimUseCase.execute(accessToken, simId, payload);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sim.updated',
        entityType: 'sim',
        entityId: simId,
        summary: 'SIM updated',
        metadata: { changedFields: Object.keys(payload) },
      });
      return result;
    }, simRules);
  }

  @Patch(':simId/reassign')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reassign SIM', description: 'Assign the SIM to a tenant/device or return it to the pool.' })
  @ApiOkResponse({ type: SystemSimDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to reassign SIMs' })
  @ApiNotFoundResponse({ description: 'SIM not found' })
  async reassignSystemSim(
    @Param('simId') simId: string,
    @Body(BodyOrDataPipe) payload: ReassignSystemSimDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.reassignSystemSimUseCase.execute(accessToken, simId, {
        tenantId: payload.tenantId,
        deviceId: payload.deviceId,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sim.reassigned',
        entityType: 'sim',
        entityId: simId,
        summary: 'SIM reassigned',
        metadata: { tenantId: payload.tenantId },
      });
      return result;
    }, simNotFoundRules);
  }

  @Patch(':simId/suspend')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Suspend or reactivate SIM' })
  @ApiOkResponse({ type: SystemSimDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to suspend SIMs' })
  @ApiNotFoundResponse({ description: 'SIM not found' })
  async suspendSystemSim(
    @Param('simId') simId: string,
    @Body(BodyOrDataPipe) payload: SuspendSystemSimDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.suspendSystemSimUseCase.execute(accessToken, simId, payload.suspend);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sim.suspension_changed',
        entityType: 'sim',
        entityId: simId,
        summary: result.message,
      });
      return result;
    }, simNotFoundRules);
  }

  @Patch(':simId/activate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Activate SIM', description: 'Marks the SIM active in our system. The mobile network is not told.' })
  @ApiOkResponse({ type: SystemSimDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to change SIM status' })
  @ApiNotFoundResponse({ description: 'SIM not found' })
  @ApiConflictResponse({ description: 'SIM cannot be activated in its current state' })
  async activateSystemSim(
    @Param('simId') simId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.bulkSystemSimStatusUseCase.executeOne(accessToken, simId, 'activate');
      await this.recordStatusChange(accessToken, simId, 'activate', { iccid: result.data.iccid });
      return result;
    }, simRules);
  }

  @Delete(':simId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete SIM', description: 'Removes a SIM that is not assigned to any tenant or device.' })
  @ApiOkResponse({ type: SystemSimDeleteResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to delete SIMs' })
  @ApiNotFoundResponse({ description: 'SIM not found' })
  @ApiConflictResponse({ description: 'SIM is assigned to a tenant or device' })
  async deleteSystemSim(
    @Param('simId') simId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(async () => {
      const result = await this.deleteSystemSimUseCase.execute(accessToken, simId);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.sim.deleted',
        entityType: 'sim',
        entityId: simId,
        summary: 'SIM deleted',
        metadata: { iccid: result.data.iccid },
      });
      return result;
    }, simRules);
  }

  private recordStatusChange(
    accessToken: string,
    simId: string,
    action: 'activate' | 'suspend' | 'reinstate',
    metadata: { bulk?: boolean; iccid: string | null },
  ) {
    return this.tryRecordActivityFromAccessToken(accessToken, {
      service: 'auth',
      action: action === 'activate' ? 'system.sim.activated' : 'system.sim.suspension_changed',
      entityType: 'sim',
      entityId: simId,
      summary: `SIM marked ${simStatusVerb(action)} in our system`,
      metadata: { ...metadata, action, networkNotified: false },
    });
  }
}
