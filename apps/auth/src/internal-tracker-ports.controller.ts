import { Controller, Get, Headers, Inject, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Portals } from '@shared/access';
import { TrackerPortsService } from './contexts/installation/application/services/tracker-ports.service';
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
  ) {}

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
