import { Controller, Get, Headers, Inject, Query, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Portals } from '@shared/access';
import { AppConfigService } from '@shared/config';
import {
  ORGANIZATION_SETTINGS_REPOSITORY,
  type OrganizationSettingsRepository,
} from './contexts/auth/session/domain/ports/organization-settings.repository.port';
import { getAuthOrm } from './contexts/auth/session/infrastructure/persistence/auth-orm';
import { InternalCallerService, type IncomingHeaders } from './internal-caller.service';

const MAX_IMEIS = 2000;

/** What fleet's end-of-day device digest needs from auth: the tenant's time zone and which trackers the carrier check blocked. */
@ApiExcludeController()
@Portals('service')
@Controller('internal/device-insights-context')
export class InternalDeviceInsightsController {
  constructor(
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
    @Inject(ORGANIZATION_SETTINGS_REPOSITORY) private readonly settings: OrganizationSettingsRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {}

  @Get()
  async context(@Headers() headers: IncomingHeaders, @Query('imeis') imeis?: string) {
    const tenantId = await this.callers.tenantFor(headers, ['fleet']);
    if (!tenantId) throw new UnauthorizedException('Invalid service token');

    const wanted = [...new Set((imeis ?? '').split(',').map((i) => i.trim()).filter((i) => /^\d{8,20}$/.test(i)))].slice(0, MAX_IMEIS);
    const [settings, carrierBlocked] = await Promise.all([
      this.settings.findByTenantId(tenantId),
      this.blocked(wanted),
    ]);
    return { status: true, message: 'success', data: { timezone: settings?.defaults?.timezone ?? null, carrierBlocked } };
  }

  private async blocked(imeis: string[]): Promise<string[]> {
    if (imeis.length === 0 || this.config.persistence.backend !== 'mikro-orm') return [];
    const connection = (await getAuthOrm(this.config.db)).em.fork().getConnection();
    const rows = await connection.execute<Array<{ imei: string }>>(
      `select imei from tracker_connections where imei in (?) and carrier_blocked_at is not null`,
      [imeis],
    );
    return rows.map((row) => row.imei);
  }
}
