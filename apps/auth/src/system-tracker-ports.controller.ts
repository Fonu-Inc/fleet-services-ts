import { Controller, Get, Headers, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Portals, Requires } from '@shared/access';
import { AdminTrackerPortsUseCases } from './contexts/installation/application/use-cases/admin-tracker-ports.use-cases';
import { bearer, mapped, ok } from './installation-http';
import { ApiErrorResponse } from './dto/api-error.dto';

const VIEW = 'data: proxyEnabled, range {start, end}, poolPorts[], enrolmentPort, previousEnrolmentPort, previousAcceptedUntil, rotatedAt, nextRotationAt, rotationIntervalMinutes, graceMinutes, activePorts[], poolUsage[] {port, devices}';

@ApiTags('System tracker ports')
@ApiBearerAuth()
@Portals('admin')
@Controller('system/tracker-ports')
export class SystemTrackerPortsController {
  constructor(@Inject(AdminTrackerPortsUseCases) private readonly ports: AdminTrackerPortsUseCases) {}

  @Get()
  @Requires('admin.installations.read')
  @ApiOperation({ summary: 'The public tracker ports: pool, current and previous enrolment port, rotation timing and how many trackers use each pool port' })
  @ApiOkResponse({ description: VIEW })
  @ApiErrorResponse(403, '"You do not have permission to perform this action"')
  async view(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.ports.view(bearer(authorization))));
  }

  @Post('rotate')
  @HttpCode(200)
  @Requires('admin.installations.manage')
  @ApiOperation({ summary: 'Pick a new enrolment port now; the old one keeps working for the grace period' })
  @ApiOkResponse({ description: VIEW })
  @ApiErrorResponse(403, '"You do not have permission to perform this action"')
  async rotate(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.ports.rotate(bearer(authorization))));
  }

  @Post('devices/:imei/move')
  @HttpCode(200)
  @Requires('admin.installations.manage')
  @ApiOperation({ summary: "Send a tracker its model's server-setup command with its pool port over data; the move is proven when the proxy next sees it on that port" })
  @ApiOkResponse({ description: 'data: fleetDeviceId, sent, imei, connection, move, carrier' })
  @ApiErrorResponse(404, '"No fleet device has this IMEI"')
  async move(@Param('imei') imei: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.ports.moveToPool(bearer(authorization), imei)));
  }
}
