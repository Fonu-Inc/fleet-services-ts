import { Controller, Get, Headers, Inject, Optional, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Portals } from '@shared/access';
import { lagosDate } from '@auth/onboarding/domain/invoice-dates';
import { IngestLicenceReader } from './ingest-licence.reader';
import { InternalCallerService, type IncomingHeaders } from './internal-caller.service';
import { TENANT_ONBOARDING_REPOSITORY, type TenantOnboardingRepository } from './tenant-onboarding.repository';
import { TENANT_SUSPENSION_REPOSITORY, type TenantSuspensionRepository } from './tenant-suspension.repository';

const SUSPENSION_CALLERS = ['tracking', 'realtime'];

/** Every suspended tenant, for services that gate their own traffic on it. */
@ApiExcludeController()
@Portals('service')
@Controller('internal/suspensions')
export class SuspensionsController {
  constructor(
    @Inject(InternalCallerService) private readonly callers: InternalCallerService,
    @Inject(TENANT_SUSPENSION_REPOSITORY) private readonly suspensions: TenantSuspensionRepository,
    @Inject(TENANT_ONBOARDING_REPOSITORY) private readonly onboardings: TenantOnboardingRepository,
    @Optional() @Inject(IngestLicenceReader) private readonly licences?: IngestLicenceReader,
  ) {}

  @Get()
  async list(@Headers() headers: IncomingHeaders) {
    if (!(await this.callers.serviceFor(headers, SUSPENSION_CALLERS))) {
      throw new UnauthorizedException('Invalid service token');
    }
    const [rows, ownerOperatorTenants, licences] = await Promise.all([
      this.suspensions.findAll(),
      this.onboardings.findTenantIdsByOrganizationType('owner_operator'),
      this.licences?.read(lagosDate(new Date())) ?? { unlicensedTenants: [], installingImeis: [] },
    ]);
    return {
      status: true,
      message: 'success',
      data: {
        tenants: rows.map((row) => ({
          tenantId: row.tenantId,
          cause: row.cause,
          reason: row.reason,
          since: row.suspendedAt.toISOString(),
        })),
        // Older ingest builds skip owner operators' device holds; current ones apply them.
        // shortcut: one unpaged list, page it once owner operators reach ~100k.
        ownerOperatorTenants,
        // No paid licence in date: ingest refuses them, except devices on an open installation job.
        unlicensedTenants: licences.unlicensedTenants,
        installingImeis: licences.installingImeis,
      },
    };
  }
}
