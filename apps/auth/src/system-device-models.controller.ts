import { Body, Controller, Headers, Inject, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Portals, Requires } from '@shared/access';
import { AdminDevicePartnersUseCases } from './contexts/device-partner/application/admin-device-partners.use-cases';
import { bearer, ok } from './installation-http';
import { mapped } from './device-partner-http';
import { ApiErrorResponse } from './dto/api-error.dto';

@ApiTags('System device models')
@ApiBearerAuth()
@Portals('admin')
@Controller('system/device-models')
export class SystemDeviceModelsController {
  constructor(@Inject(AdminDevicePartnersUseCases) private readonly partners: AdminDevicePartnersUseCases) {}

  @Patch(':id/platform-values')
  @Requires('admin.device_partners.manage')
  @ApiOperation({ summary: "Override a model's reporting intervals, heartbeat or APN; null resets a key to the recommended value. The id is a partner model or a catalogue model" })
  @ApiBody({ schema: { type: 'object', properties: {
    interval_moving: { type: 'integer', nullable: true, description: 'Seconds' },
    interval_parked: { type: 'integer', nullable: true, description: 'Seconds' },
    heartbeat_minutes: { type: 'integer', nullable: true, description: 'Minutes' },
    apn: { type: 'string', nullable: true },
  } } })
  @ApiOkResponse({ description: 'data: the admin model view (for a partner model) or {deviceModelId, platformValues[]}; platformValues [{key, label, unit, value, recommended, min, max, overridden}]' })
  @ApiErrorResponse(400, '"Use between 10 and 60 seconds; we recommend 30"')
  @ApiErrorResponse(404, '"Device model not found"')
  @ApiErrorResponse(409, '"Approve the model first; its platform values live on the catalogue model"')
  async update(@Param('id') id: string, @Body() body: Record<string, unknown>, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.partners.setPlatformValues(bearer(authorization), id, body ?? {})), 'Platform values updated');
  }
}
