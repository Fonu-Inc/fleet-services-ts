import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Inject,
  Headers,
  Patch,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { uploadLimits } from '@shared/http';
import {
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiForbiddenResponse,
  ApiTags,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiOperation,
  ApiCreatedResponse,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import {
  ReinstateSystemDeviceUseCase,
  DecommissionSystemDeviceUseCase,
  SuspendSystemDeviceUseCase,
} from './suspend-system-device.use-cases';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { SuspendSystemDeviceDto } from './dto/device-setup.dto';
import {
  AssignSystemDevicesDto,
  RetryDeviceProvisioningDto,
  UpdateSystemDeviceDto,
} from './dto/system-device.dto';
import {
  AssignSystemDevicesUseCase,
  ImportSystemDeviceStockUseCase,
  type PartialStockImportError,
  RetryDeviceProvisioningUseCase,
  UpdateSystemDeviceUseCase,
} from './update-system-device.use-cases';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { UserNotFoundError } from './contexts/auth/session';
import { SystemDeviceDetailResponse } from './dto/auth.schema';
import { GetSystemDeviceDetailUseCase, SystemDeviceNotFoundError } from './get-system-device-detail.use-case';
import { Portals, OnResource } from '@shared/access';
import { StockCsvError } from '@auth/device-stock/application/support/system-device-stock-csv';
import { on, rethrowAs } from '@shared/errors';
import { deviceActionRules } from './system-devices.shared';

const MAX_STOCK_CSV_BYTES = 2 * 1024 * 1024;

@ApiTags('System Devices')
@Portals('admin')
@OnResource('admin.devices')
@Controller('system/devices')
export class SystemDeviceActionsController extends BaseAuthController {
  constructor(
    @Inject(GetSystemDeviceDetailUseCase) private readonly getSystemDeviceDetailUseCase: GetSystemDeviceDetailUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(SuspendSystemDeviceUseCase) private readonly suspendSystemDeviceUseCase: SuspendSystemDeviceUseCase,
    @Inject(ReinstateSystemDeviceUseCase) private readonly reinstateSystemDeviceUseCase: ReinstateSystemDeviceUseCase,
    @Inject(DecommissionSystemDeviceUseCase)
    private readonly decommissionSystemDeviceUseCase: DecommissionSystemDeviceUseCase,
    @Inject(UpdateSystemDeviceUseCase)
    private readonly updateSystemDeviceUseCase: UpdateSystemDeviceUseCase,
    @Inject(AssignSystemDevicesUseCase)
    private readonly assignSystemDevicesUseCase: AssignSystemDevicesUseCase,
    @Inject(ImportSystemDeviceStockUseCase)
    private readonly importSystemDeviceStockUseCase: ImportSystemDeviceStockUseCase,
    @Inject(RetryDeviceProvisioningUseCase)
    private readonly retryDeviceProvisioningUseCase: RetryDeviceProvisioningUseCase,
  ) {
    super(activityLogService);
  }

  @Post('assign')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Record devices as assigned to a tenant',
    description:
      'Moves one or more platform-held devices to a tenant. The devices become assignable to vehicles in that tenant fleet.',
  })
  @ApiCreatedResponse({ description: 'Devices assigned' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to assign devices' })
  @ApiBadRequestResponse({ description: 'No devices chosen, or a device is suspended or decommissioned' })
  @ApiNotFoundResponse({ description: 'A chosen device was not found' })
  async assignSystemDevices(
    @Body(BodyOrDataPipe) payload: AssignSystemDevicesDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.assignSystemDevicesUseCase.execute(
        accessToken,
        payload.tenantId,
        payload.deviceIds,
        payload.notes,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device.assigned',
        entityType: 'device',
        entityId: payload.deviceIds.join(','),
        summary: 'Devices assigned to tenant',
        metadata: { tenantId: payload.tenantId, deviceIds: payload.deviceIds, notes: payload.notes ?? null },
      });
      return result;
    }, deviceActionRules);
  }

  @Post('stock/import')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Import platform device stock',
    description:
      'Registers devices the platform holds itself from a CSV (header imei,manufacturer,model[,name]). An IMEI that already exists is left untouched, so a file can be re-imported safely.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } },
  })
  @ApiCreatedResponse({
    description:
      'Stock imported. data holds total, created, skippedExisting, the first rejected lines and rejectedTotal.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to import device stock' })
  @ApiBadRequestResponse({ description: 'Missing file, unreadable CSV, or no importable rows' })
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_STOCK_CSV_BYTES)))
  async importSystemDeviceStock(
    @UploadedFile() file?: { buffer: Buffer },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (!file?.buffer?.length) throw new BadRequestException('Missing CSV file');

    const recordImport = (
      totals: { total: number; created: number; skippedExisting: number; rejectedTotal: number },
      partial: boolean,
    ) =>
      this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device.stock_imported',
        entityType: 'device',
        entityId: 'platform-stock',
        summary: partial ? 'Platform device stock partly imported' : 'Platform device stock imported',
        metadata: {
          total: totals.total,
          created: totals.created,
          skippedExisting: totals.skippedExisting,
          rejectedTotal: totals.rejectedTotal,
          partial,
        },
      });

    return rethrowAs(async () => {
      try {
        const result = await this.importSystemDeviceStockUseCase.execute(accessToken, file.buffer.toString('utf8'));
        await recordImport(result.data, false);
        return result;
      } catch (error) {
        const partialTotals = (error as PartialStockImportError).partialTotals;
        if (partialTotals && partialTotals.created > 0) await recordImport(partialTotals, true);
        throw error;
      }
    }, [on(StockCsvError, (e) => new BadRequestException(e.message)), ...deviceActionRules]);
  }

  @Post('retry-provisioning')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Retry failed tracker registrations',
    description:
      'Re-queues devices whose registration with the tracking service failed, for the ids given or, with none, every failed device. Registered, pending and decommissioned devices are left alone.',
  })
  @ApiCreatedResponse({ description: 'data.requeued is the number of devices queued for another attempt' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to retry device registrations' })
  @ApiBadRequestResponse({ description: 'More than 500 ids, or an id is not valid' })
  async retryDeviceProvisioning(
    @Body(BodyOrDataPipe) payload: RetryDeviceProvisioningDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.retryDeviceProvisioningUseCase.execute(accessToken, payload.deviceIds);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device.provisioning_retried',
        entityType: 'device',
        entityId: 'provisioning-retry',
        summary: `Retried tracker registration for ${result.data.requeued} device(s)`,
        metadata: { requeued: result.data.requeued, requested: payload.deviceIds?.length ?? 'all_failed' },
      });
      return result;
    }, deviceActionRules);
  }

  @Patch(':deviceId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Edit a device record',
    description:
      'Corrects the make, model, firmware, protocol or service state of a device, whatever tenant holds it.',
  })
  @ApiOkResponse({ description: 'The updated device' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to edit devices' })
  @ApiBadRequestResponse({ description: 'Nothing to change, or a value is not valid' })
  @ApiNotFoundResponse({ description: 'Device not found' })
  async updateSystemDevice(
    @Param('deviceId') deviceId: string,
    @Body(BodyOrDataPipe) payload: UpdateSystemDeviceDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.updateSystemDeviceUseCase.execute(accessToken, deviceId, payload);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device.updated',
        entityType: 'device',
        entityId: deviceId,
        summary: 'Device details updated',
        metadata: { ...payload },
      });
      return result;
    }, deviceActionRules);
  }

  @Post(':deviceId/suspend')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Suspend a device',
    description:
      'Takes a device out of service platform-wide. Releases any vehicle assignment and remembers where the device was so reinstating it does not restart the installation.',
  })
  @ApiOkResponse({ description: 'The suspended device' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to suspend devices' })
  @ApiNotFoundResponse({ description: 'Device not found' })
  @ApiBadRequestResponse({ description: 'The device is already suspended, or has been decommissioned' })
  async suspendSystemDevice(
    @Param('deviceId') deviceId: string,
    @Body(BodyOrDataPipe) payload: SuspendSystemDeviceDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.suspendSystemDeviceUseCase.execute(
        accessToken,
        deviceId,
        payload?.reason,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device.suspended',
        entityType: 'device',
        entityId: deviceId,
        summary: 'Device suspended',
        metadata: { reason: payload?.reason ?? null },
      });
      return result;
    }, deviceActionRules);
  }

  @Post(':deviceId/reinstate')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reinstate a suspended device',
    description:
      'Returns a suspended device to service. A device that was assigned comes back assignable, because its vehicle link was released on suspension.',
  })
  @ApiOkResponse({ description: 'The reinstated device' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to reinstate devices' })
  @ApiNotFoundResponse({ description: 'Device not found' })
  @ApiBadRequestResponse({ description: 'The device is not suspended' })
  async reinstateSystemDevice(
    @Param('deviceId') deviceId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.reinstateSystemDeviceUseCase.execute(accessToken, deviceId);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device.reinstated',
        entityType: 'device',
        entityId: deviceId,
        summary: 'Device reinstated',
      });
      return result;
    }, deviceActionRules);
  }

  @Post(':deviceId/decommission')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Decommission a device',
    description:
      'Retires a device permanently and releases any vehicle assignment. One-way: nothing moves a device out of decommissioned. Tenants cannot do this; they can only mark a device faulty.',
  })
  @ApiOkResponse({ description: 'The decommissioned device' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to decommission devices' })
  @ApiNotFoundResponse({ description: 'Device not found' })
  @ApiBadRequestResponse({ description: 'The device is already decommissioned' })
  async decommissionSystemDevice(
    @Param('deviceId') deviceId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.decommissionSystemDeviceUseCase.execute(accessToken, deviceId);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device.decommissioned',
        entityType: 'device',
        entityId: deviceId,
        summary: 'Device decommissioned',
      });
      return result;
    }, deviceActionRules);
  }

  // Declared AFTER every literal system/devices/* route so the :deviceId param
  // cannot swallow `summary`, `export`, or `catalog`.

  @Get(':deviceId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get system device detail',
    description:
      'Returns the full detail record for a single device, including battery, firmware, and protocol.',
  })
  @ApiOkResponse({ type: SystemDeviceDetailResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view device inventory',
  })
  @ApiNotFoundResponse({ description: 'Device not found' })
  async getSystemDeviceDetail(
    @Param('deviceId') deviceId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getSystemDeviceDetailUseCase.execute(
      accessToken,
      deviceId,
    ), [
      ...accessTokenRules,
      on(SystemDeviceNotFoundError, (e) => new NotFoundException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }
}
