import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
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

  @Post(':imei/query')
  @HttpCode(200)
  @Requires('admin.installations.manage')
  @ApiOperation({ summary: "Send the model's read-only settings or location command to the tracker over data" })
  @ApiBody({ schema: { type: 'object', required: ['purpose'], properties: { purpose: { type: 'string', enum: ['settings_read', 'location'] } } } })
  @ApiOkResponse({ description: 'data: sent, queued, reason, command (the text sent), sentAt' })
  @ApiErrorResponse(400, 'purpose is not settings_read or location')
  @ApiErrorResponse(404, '"No fleet device has this IMEI"')
  @ApiErrorResponse(409, 'The model has no command for this purpose, or it needs values filled in')
  async query(@Param('imei') imei: string, @Body() body: { purpose?: unknown } | undefined, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.ports.query(bearer(authorization), imei, body?.purpose)), 'Command sent');
  }

  @Get(':imei/replies')
  @Requires('admin.installations.read')
  @ApiOperation({ summary: "The tracker's replies over data since a time, with its session state" })
  @ApiQuery({ name: 'since', required: false, description: 'ISO time; replies at or after it' })
  @ApiOkResponse({ description: 'data: reachable, replies [{text, at}], online, gpsFix {valid, fixTime} | null' })
  async replies(@Param('imei') imei: string, @Query('since') since?: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.ports.replies(bearer(authorization), imei, since)));
  }
}
