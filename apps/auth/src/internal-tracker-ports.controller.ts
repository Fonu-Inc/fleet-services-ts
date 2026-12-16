import { timingSafeEqual } from 'node:crypto';
import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Inject, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import { AppConfigService } from '@shared/config';
import { rethrowAs, on } from '@shared/errors';
import { ApiExcludeController } from '@nestjs/swagger';
import { Portals } from '@shared/access';
import { TrackerPortsService } from './contexts/installation/application/services/tracker-ports.service';
import { TrackerConnectionInputError, TrackerConnectionsService } from './contexts/installation/application/services/tracker-connections.service';
import { InternalCallerService, type IncomingHeaders } from './internal-caller.service';
import { ok } from './installation-http';

/** The host proxy asks here which public tracker ports to listen on, with a token for the tracker-proxy service account. */
@ApiExcludeController()
@Portals('service')
@Controller('internal/tracker-ports')
export class InternalTrackerPortsController {
  constructor(
    @Inject(TrackerPortsService) private readonly ports: TrackerPortsService,
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
    @Inject(TrackerConnectionsService) private readonly connections: TrackerConnectionsService,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  /** The host proxy reports each tracker connection: {imei, port, at}, with the shared proxy token. */
  @Post('connections')
  @Portals('public')
  @HttpCode(202)
  async connection(@Body() body: { imei?: unknown; port?: unknown; at?: unknown }, @Headers('x-tracker-proxy-token') token?: string) {
    if (!proxyTokenMatches(this.config.trackerProxy.token, token)) throw new UnauthorizedException('Invalid tracker proxy token');
    await rethrowAs(() => this.connections.record(body ?? {}), [on(TrackerConnectionInputError, (e) => new BadRequestException(e.message))]);
    return ok({ accepted: true });
  }

  @Get('active')
  async active(@Headers() headers: IncomingHeaders) {
    if (!(await this.callers.serviceFor(headers, ['tracker-proxy']))) throw new UnauthorizedException('Invalid service token');
    const view = await this.ports.view();
    if (!view) throw new NotFoundException('The tracker port settings are missing');
    return ok({
      ports: view.activePorts,
      poolPorts: view.poolPorts,
      enrolmentPort: view.enrolmentPort,
      previousEnrolmentPort: view.previousAcceptedUntil ? view.previousEnrolmentPort : null,
      range: view.range,
    });
  }
}

export function proxyTokenMatches(expected: string | undefined, given: string | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
