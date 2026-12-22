import { Body, Controller, Headers, Inject, Post, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Portals } from '@shared/access';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { RecordUsageEventDto } from './dto/record-usage-event.dto';
import { InternalCallerService, type IncomingHeaders } from './internal-caller.service';
import { PLATFORM_USAGE_REPOSITORY, type PlatformUsageRepository } from './platform-usage-events';

/** Service-to-service only: other services write platform cost events here. */
@ApiExcludeController()
@Portals('service')
@Controller('internal/usage/events')
export class InternalUsageEventsController {
  constructor(
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
    @Inject(PLATFORM_USAGE_REPOSITORY) private readonly usage: PlatformUsageRepository,
  ) {}

  @Post()
  async record(@Body(BodyOrDataPipe) payload: RecordUsageEventDto, @Headers() headers: IncomingHeaders) {
    if (!(await this.callers.serviceFor(headers, ['fleet', 'tracking']))) {
      throw new UnauthorizedException('Invalid service token');
    }
    const data = await this.usage.append({
      occurredAt: new Date(payload.occurredAt),
      kind: payload.kind,
      purpose: payload.reasonCode,
      // Tenant comes from the verified call, never the body; none means a platform-wide cost.
      tenantId: this.callers.actingTenant(headers),
      subjectType: payload.linkedType ?? null,
      subjectId: payload.linkedId ?? null,
      provider: payload.provider,
      providerReference: null,
      units: payload.units,
      unitName: payload.unitName,
      outcome: null,
      isRetry: false,
      sourceId: payload.sourceId,
      actorType: payload.actorType,
      actorId: payload.actorId ?? null,
      details: payload.details,
    });
    return { status: true, message: 'success', data };
  }
}
