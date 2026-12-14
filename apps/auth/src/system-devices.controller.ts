import {
  BadRequestException,
  Res,
  Body,
  Controller,
  Get,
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
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import {
  SystemDeviceSummaryResponse,
  SystemDeviceManufacturersResponse,
  SystemDeviceMessageRateResponse,
  SystemDeviceInventoryListResponse,
} from './dto/auth.schema';
import { ExportSystemDeviceInventoryUseCase } from './export-system-device-inventory.use-case';
import { parseSnapshotPeriod } from './system-snapshot-period';
import {
  ApiInventoryFilters,
  parseDeviceInventoryQuery,
} from './system-device-inventory-query';
import { GetSystemDeviceManufacturersUseCase, MANUFACTURER_SCOPES, type ManufacturerScope } from './get-system-device-manufacturers.use-case';
import { GetSystemDeviceMessageRateUseCase } from './get-system-device-message-rate.use-case';
import { GetSystemDeviceSummaryUseCase } from './get-system-device-summary.use-case';
import { ListSystemDeviceInventoryUseCase } from './list-system-device-inventory.use-case';
import { ListStillReportingDevicesUseCase } from './list-still-reporting-devices.use-case';
import { ListUnrecognisedDevicesUseCase } from './list-unrecognised-devices.use-case';
import { ManageUnrecognisedDeviceUseCase } from './manage-unrecognised-device.use-case';
import { UnrecognisedDeviceActionDto } from './dto/unrecognised-device-action.dto';
import type { QuarantineAction } from './tracking-gate.client';
import { Portals, OnResource } from '@shared/access';
import { rethrowAs } from '@shared/errors';
import { userNotFoundRules, deviceActionRules } from './system-devices.shared';

const QUARANTINE_AUDIT: Record<QuarantineAction, { action: string; summary: string }> = {
  dismiss: { action: 'dismissed', summary: 'Unrecognised device dismissed' },
  block: { action: 'blocked', summary: 'Unrecognised device blocked' },
  unblock: { action: 'unblocked', summary: 'Unrecognised device unblocked' },
};

@ApiTags('System Devices')
@Portals('admin')
@OnResource('admin.devices')
@Controller('system/devices')
export class SystemDevicesController extends BaseAuthController {
  constructor(
    @Inject(ExportSystemDeviceInventoryUseCase) private readonly exportSystemDeviceInventoryUseCase: ExportSystemDeviceInventoryUseCase,
    @Inject(GetSystemDeviceSummaryUseCase) private readonly getSystemDeviceSummaryUseCase: GetSystemDeviceSummaryUseCase,
    @Inject(GetSystemDeviceManufacturersUseCase)
    private readonly getSystemDeviceManufacturersUseCase: GetSystemDeviceManufacturersUseCase,
    @Inject(GetSystemDeviceMessageRateUseCase)
    private readonly getSystemDeviceMessageRateUseCase: GetSystemDeviceMessageRateUseCase,
    @Inject(ListSystemDeviceInventoryUseCase) private readonly listSystemDeviceInventoryUseCase: ListSystemDeviceInventoryUseCase,
    @Inject(ListStillReportingDevicesUseCase) private readonly listStillReportingDevicesUseCase: ListStillReportingDevicesUseCase,
    @Inject(ListUnrecognisedDevicesUseCase) private readonly listUnrecognisedDevicesUseCase: ListUnrecognisedDevicesUseCase,
    @Inject(ManageUnrecognisedDeviceUseCase) private readonly manageUnrecognisedDeviceUseCase: ManageUnrecognisedDeviceUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Get('summary')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system device summary',
    description:
      'Returns platform-wide device inventory and device catalog summary metrics for system admins.',
  })
  @ApiOkResponse({ type: SystemDeviceSummaryResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view device summary data',
  })
  async getSystemDeviceSummary(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemDeviceSummaryUseCase.execute(accessToken), userNotFoundRules);
  }

  @Get('manufacturers')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get device count per manufacturer',
    description: 'Returns how many devices each hardware manufacturer has, largest first.',
  })
  @ApiQuery({ name: 'period', required: false, enum: ['7d', '30d', '90d', 'all'], description: 'Only devices added in this window; default all' })
  @ApiQuery({ name: 'scope', required: false, enum: MANUFACTURER_SCOPES, description: 'assigned = tenant-held, non-faulty devices only; default all' })
  @ApiBadRequestResponse({ description: 'Invalid period or scope' })
  @ApiOkResponse({ type: SystemDeviceManufacturersResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view device summary data',
  })
  async getSystemDeviceManufacturers(
    @Headers('authorization') authorization?: string,
    @Query('period') periodParam?: string,
    @Query('scope') scopeParam?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    const period = parseSnapshotPeriod(periodParam);
    if (!period) throw new BadRequestException('period must be one of 7d, 30d, 90d, all');
    const scope = (scopeParam ?? 'all') as ManufacturerScope;
    if (!MANUFACTURER_SCOPES.includes(scope)) throw new BadRequestException('scope must be one of all, assigned');

    return rethrowAs(() => this.getSystemDeviceManufacturersUseCase.execute(accessToken, period, scope), userNotFoundRules);
  }

  @Get('messages-per-hour')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get device location messages per hour',
    description: 'Accepted location messages in the last hour and per hour for 24 hours, from the tracking service. Counts restart when tracking restarts; gateReachable is false when tracking cannot be reached.',
  })
  @ApiOkResponse({ type: SystemDeviceMessageRateResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view device message rates',
  })
  async getSystemDeviceMessageRate(
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemDeviceMessageRateUseCase.execute(accessToken), userNotFoundRules);
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system device inventory',
    description:
      'Returns one page of the platform-wide read-only device inventory for system admins, with stat-card counts for the selected scope.',
  })
  @ApiInventoryFilters()
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Default 50, clamped to 1..200',
  })
  @ApiQuery({
    name: 'ids',
    required: false,
    type: String,
    description: 'Comma-separated device ids, at most 100',
  })
  @ApiOkResponse({ type: SystemDeviceInventoryListResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view device inventory',
  })
  async listSystemDeviceInventory(
    @Headers('authorization') authorization?: string,
    @Query() query?: Record<string, unknown>,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listSystemDeviceInventoryUseCase.execute(
      accessToken,
      parseDeviceInventoryQuery(query ?? {}),
    ), userNotFoundRules);
  }

  @Get('still-reporting')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List suspended devices still sending data',
    description:
      'Devices the ingest gate saw reporting after their suspension. gateReachable is false, with an empty list, when the gate cannot be asked.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view device inventory',
  })
  async listStillReporting(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listStillReportingDevicesUseCase.execute(accessToken), userNotFoundRules);
  }

  @Get('unrecognised')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List unrecognised devices sending data',
    description:
      'Senders whose IMEI is not registered to any company. Their data is held back, not stored. trackingReachable is false, with an empty list, when tracking cannot be asked.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view device inventory',
  })
  async listUnrecognised(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listUnrecognisedDevicesUseCase.execute(accessToken), userNotFoundRules);
  }

  @Post('unrecognised/:imei/dismiss')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Dismiss an unrecognised device',
    description: 'Marks the sender as reviewed. Its data stays held back and it is cleared after 30 days.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to manage unrecognised devices' })
  @ApiNotFoundResponse({ description: 'The sender is not in the list' })
  async dismissUnrecognised(
    @Param('imei') imei: string,
    @Body(BodyOrDataPipe) payload: UnrecognisedDeviceActionDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.actOnUnrecognised(imei, 'dismiss', payload, authorization);
  }

  @Post('unrecognised/:imei/block')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Block an unrecognised device',
    description: 'Refuses the sender at ingest from now on. Its messages are no longer counted or listed again.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to manage unrecognised devices' })
  @ApiNotFoundResponse({ description: 'The sender is not in the list' })
  async blockUnrecognised(
    @Param('imei') imei: string,
    @Body(BodyOrDataPipe) payload: UnrecognisedDeviceActionDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.actOnUnrecognised(imei, 'block', payload, authorization);
  }

  @Post('unrecognised/:imei/unblock')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Unblock an unrecognised device',
    description: 'Lifts the block and puts the sender back in the open list. It is held back, not stored, until it is registered.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to manage unrecognised devices' })
  @ApiNotFoundResponse({ description: 'The sender is not in the list' })
  async unblockUnrecognised(
    @Param('imei') imei: string,
    @Body(BodyOrDataPipe) payload: UnrecognisedDeviceActionDto,
    @Headers('authorization') authorization?: string,
  ) {
    return this.actOnUnrecognised(imei, 'unblock', payload, authorization);
  }

  private async actOnUnrecognised(
    imei: string,
    action: QuarantineAction,
    payload: UnrecognisedDeviceActionDto,
    authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const { actorId, ...result } = await this.manageUnrecognisedDeviceUseCase.execute(accessToken, imei, action, payload?.reason);
      const reason = payload.reason.trim();
      const recorded = await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: `system.device.unrecognised.${QUARANTINE_AUDIT[action].action}`,
        entityType: 'device',
        entityId: imei,
        summary: QUARANTINE_AUDIT[action].summary,
        metadata: { reason },
      });
      if (!recorded) {
        this.logger.error(`quarantine_audit_lost:${action}:${imei}:actor=${actorId}:reason=${reason}`);
      }
      return result;
    }, deviceActionRules);
  }

  @Get('export')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Export system device inventory',
    description:
      'Exports every device matching the filters as a CSV file. page and limit are ignored.',
  })
  @ApiInventoryFilters()
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: 'CSV export of the system device inventory',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to export device inventory',
  })
  async exportSystemDeviceInventory(
    @Headers('authorization') authorization: string | undefined,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true })
    response: { setHeader(name: string, value: string): void },
  ) {
    const accessToken = this.requireAccessToken(authorization);

    const { filters } = parseDeviceInventoryQuery(query);
    return rethrowAs(async () => {
      const exported = await this.exportSystemDeviceInventoryUseCase.execute(
        accessToken,
        filters,
      );
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${exported.filename}"`,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.devices.exported',
        entityType: 'device',
        entityId: 'system-device-inventory',
        summary: 'Exported system device inventory',
        metadata: {
          filters,
          exportedRowCount: exported.csv
            ? Math.max(exported.csv.split('\n').length - 1, 0)
            : 0,
        },
      });
      return new StreamableFile(Buffer.from(exported.csv, 'utf8'));
    }, userNotFoundRules);
  }
}
