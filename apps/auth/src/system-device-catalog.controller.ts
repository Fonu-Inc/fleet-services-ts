import {
  ConflictException,
  Res,
  Body,
  Controller,
  Get,
  GoneException,
  NotFoundException,
  Param,
  Post,
  Inject,
  Headers,
  StreamableFile,
  Patch,
  UnauthorizedException,
  Query,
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
  ApiQuery,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { UserNotFoundError } from './contexts/auth/session';
import { DeleteSystemDeviceModelUseCase } from '@auth/device-catalog/application/use-cases/delete-system-device-model.use-case';
import {
  SystemDeviceCatalogModelResponse,
  SystemDeviceCatalogListResponse,
  SystemDeviceCatalogDeleteResponse,
} from './dto/auth.schema';
import { UpdateSystemDeviceModelDto } from './dto/update-system-device-model.dto';
import { ExportSystemDeviceCatalogUseCase } from '@auth/device-catalog/application/use-cases/export-system-device-catalog.use-case';
import { ListSystemDeviceCatalogUseCase } from '@auth/device-catalog/application/use-cases/list-system-device-catalog.use-case';
import { SystemDeviceModelConflictError, SystemDeviceModelNotFoundError } from '@auth/device-catalog/domain/system-device-model.errors';
import { UpdateSystemDeviceModelUseCase } from '@auth/device-catalog/application/use-cases/update-system-device-model.use-case';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';
import { userNotFoundRules } from './system-devices.shared';

@ApiTags('System Devices')
@Portals('admin')
@OnResource('admin.devices')
@Controller('system/devices')
export class SystemDeviceCatalogController extends BaseAuthController {
  constructor(
    @Inject(DeleteSystemDeviceModelUseCase) private readonly deleteSystemDeviceModelUseCase: DeleteSystemDeviceModelUseCase,
    @Inject(ListSystemDeviceCatalogUseCase) private readonly listSystemDeviceCatalogUseCase: ListSystemDeviceCatalogUseCase,
    @Inject(UpdateSystemDeviceModelUseCase) private readonly updateSystemDeviceModelUseCase: UpdateSystemDeviceModelUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(ExportSystemDeviceCatalogUseCase) private readonly exportSystemDeviceCatalogUseCase: ExportSystemDeviceCatalogUseCase,
  ) {
    super(activityLogService);
  }

  @Get('catalog')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List system device catalog',
    description:
      'Returns the global device manufacturer/model catalog used by system admins and tenant onboarding.',
  })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['supported', 'deprecated', 'blocked'],
  })
  @ApiOkResponse({ type: SystemDeviceCatalogListResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to view the device catalog',
  })
  async listSystemDeviceCatalog(
    @Headers('authorization') authorization?: string,
    @Query('search') search?: string,
    @Query('status') status?: 'supported' | 'deprecated' | 'blocked',
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listSystemDeviceCatalogUseCase.execute(accessToken, {
      search,
      status,
    }), userNotFoundRules);
  }

  @Get('catalog/export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export device catalog as CSV' })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, enum: ['supported', 'deprecated', 'blocked'] })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV export', schema: { type: 'string', format: 'binary' } })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not a system actor' })
  async exportSystemDeviceCatalog(
    @Headers('authorization') authorization: string | undefined,
    @Query('search') search: string | undefined,
    @Query('status') status: 'supported' | 'deprecated' | 'blocked' | undefined,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
  ) {
    const accessToken = this.requireAccessToken(authorization);
    return this.withAccessToken(async () => {
      const exported = await this.exportSystemDeviceCatalogUseCase.execute(accessToken, { search, status });
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
      return new StreamableFile(Buffer.from(exported.csv, 'utf8'));
    });
  }

  @Post('catalog')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Retired: use the manufacturer stock CSV upload', deprecated: true })
  async createSystemDeviceModel(@Headers('authorization') authorization?: string) {
    if (!this.extractBearerToken(authorization)) throw new UnauthorizedException('Missing authorization');
    throw new GoneException('Use Add Manufacturer to upload a model with its initial device stock');
  }

  @Patch('catalog/:deviceModelId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update system device catalog model',
    description:
      'Updates a manufacturer/model entry in the global device catalog.',
  })
  @ApiOkResponse({ type: SystemDeviceCatalogModelResponse })
  @ApiBadRequestResponse({ description: 'Invalid request payload' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to update device catalog models',
  })
  @ApiConflictResponse({
    description:
      'A device model with the same manufacturer and model already exists',
  })
  @ApiNotFoundResponse({ description: 'Device model not found' })
  async updateSystemDeviceModel(
    @Param('deviceModelId') deviceModelId: string,
    @Body(BodyOrDataPipe) payload: UpdateSystemDeviceModelDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.updateSystemDeviceModelUseCase.execute({
        accessToken,
        deviceModelId,
        manufacturer: payload.manufacturer,
        model: payload.model,
        deviceType: payload.deviceType,
        protocolType: payload.protocolType,
        defaultPort: payload.defaultPort,
        supportedFeatures: payload.supportedFeatures,
        status: payload.status,
        configurationInstructions: payload.configurationInstructions,
      });
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device_model.updated',
        entityType: 'device_model',
        entityId: result.data.id,
        summary: 'System device catalog model updated',
        metadata: {
          manufacturer: result.data.manufacturer,
          model: result.data.model,
          status: result.data.status,
          protocolType: result.data.protocolType,
        },
      });
      return result;
    }, [
      ...accessTokenRules,
      on(SystemDeviceModelNotFoundError, (e) => new NotFoundException(e.message)),
      on(SystemDeviceModelConflictError, (e) => new ConflictException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }

  @Delete('catalog/:deviceModelId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Delete system device catalog model',
    description:
      'Deletes a manufacturer/model entry from the global device catalog.',
  })
  @ApiOkResponse({ type: SystemDeviceCatalogDeleteResponse })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({
    description: 'Caller is not permitted to delete device catalog models',
  })
  @ApiNotFoundResponse({ description: 'Device model not found' })
  async deleteSystemDeviceModel(
    @Param('deviceModelId') deviceModelId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.deleteSystemDeviceModelUseCase.execute(
        accessToken,
        deviceModelId,
      );
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.device_model.deleted',
        entityType: 'device_model',
        entityId: deviceModelId,
        summary: 'System device catalog model deleted',
      });
      return result;
    }, [
      ...accessTokenRules,
      on(SystemDeviceModelNotFoundError, (e) => new NotFoundException(e.message)),
      on(UserNotFoundError, (e) => new NotFoundException(e.message)),
    ]);
  }
}
