import {
  Controller,
  Get,
  Headers,
  Inject,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { BaseAuthController } from './base.controller';
import { ActivityLogService } from './activity-log.service';
import { InternalCallerService, type IncomingHeaders } from './internal-caller.service';
import {
  DEVICE_MODEL_CATALOG_REPOSITORY,
  type DeviceModelCatalogRepository,
} from '@auth/device-catalog/domain/device-model-catalog.repository';
import { toSystemDeviceModelResponse } from '@auth/device-catalog/application/support/system-device-model.presenter';
import { Portals } from '@shared/access';

/**
 * Read-only device catalogue for other services.
 *
 * Fleet runs the installation queue and has to show the protocol, the port and
 * the fitting instructions for each model. That is platform reference data,
 * not tenant data, so it stays owned here and is read from here. A second copy
 * in fleet would drift the moment a model's port changed.
 *
 * Any valid service token reads it. The platform-admin endpoints that write the
 * catalogue are elsewhere and stay behind their own check: a service needing
 * to read reference data is not a reason to hand it an admin role.
 */
@ApiExcludeController()
@Portals('service')
@Controller('internal/device-catalog')
export class InternalDeviceCatalogController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) protected readonly activityLogService: ActivityLogService,
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
    @Inject(DEVICE_MODEL_CATALOG_REPOSITORY)
    private readonly catalog: DeviceModelCatalogRepository,
  ) {
    super(activityLogService);
  }

  @Get('models')
  async models(
    @Headers() headers: IncomingHeaders,
    @Query('manufacturer') manufacturer?: string,
    @Query('model') model?: string,
  ) {
    if (!(await this.callers.tenantFor(headers, ['fleet']))) {
      throw new UnauthorizedException('Invalid service token');
    }

    if (manufacturer?.trim() && model?.trim()) {
      const found = await this.catalog.findByManufacturerAndModel(
        manufacturer.trim(),
        model.trim(),
      );
      return {
        status: true,
        message: 'success',
        data: { models: found ? [toSystemDeviceModelResponse(found)] : [] },
      };
    }

    const models = await this.catalog.findAll();
    return {
      status: true,
      message: 'success',
      data: { models: models.map(toSystemDeviceModelResponse) },
    };
  }
}
