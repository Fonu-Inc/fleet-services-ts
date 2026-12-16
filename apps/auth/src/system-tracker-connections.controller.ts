import { Controller, Get, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Portals, Requires } from '@shared/access';
import { AdminTrackerPortsUseCases } from './contexts/installation/application/use-cases/admin-tracker-ports.use-cases';
import { bearer, mapped, ok } from './installation-http';
import { ApiErrorResponse } from './dto/api-error.dto';

const VIEW = 'data: imei; connection {port, at, onPermanentPort} | null; move {movedAt, attempts, lastAttemptAt, error, alertedAt} | null; carrier {carrier mtn|other|unknown|null, detail, checkedAt, blocked, blockedAt, reason, clearedBy, clearedAt, apnProbeSentAt, apnReported} | null';

@ApiTags('System tracker ports')
@ApiBearerAuth()
@Portals('admin')
@Controller('system/devices')
export class SystemTrackerConnectionsController {
  constructor(@Inject(AdminTrackerPortsUseCases) private readonly ports: AdminTrackerPortsUseCases) {}

  @Get(':imei/connection')
  @Requires('admin.installations.read')
  @ApiOperation({ summary: "A tracker's latest proxy connection, its move to the permanent port, and its carrier block state" })
  @ApiOkResponse({ description: VIEW })
  async connection(@Param('imei') imei: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.ports.connection(bearer(authorization), imei)));
  }

  @Post(':imei/carrier-block/clear')
  @HttpCode(200)
  @Requires('admin.installations.manage')
  @ApiOperation({ summary: 'Lift a carrier block; the tracker is not blocked again on the same evidence' })
  @ApiOkResponse({ description: VIEW })
  @ApiErrorResponse(404, '"This tracker is not blocked"')
  async clear(@Param('imei') imei: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.ports.clearCarrierBlock(bearer(authorization), imei)), 'Carrier block cleared');
  }
}
