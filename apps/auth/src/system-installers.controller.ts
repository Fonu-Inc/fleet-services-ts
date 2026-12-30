import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Portals, Requires } from '@shared/access';
import { EmailTakenError, ForbiddenError } from './contexts/auth/session';
import { OnboardingValidationError } from './contexts/onboarding/domain/onboarding-application.validation';
import {
  INSTALLER_STATUSES,
  InstallerNotFoundError,
  InstallerStateError,
  type InstallerAvailability,
  type InstallerStatus,
} from './contexts/installation/domain/installer';
import { ManageInstallersUseCases } from './contexts/installation/application/use-cases/manage-installers.use-cases';
import { CreateInstallerDto, ReportInstallerDto, UpdateInstallerDto } from './dto/installers.dto';
import { on, rethrowAs } from '@shared/errors';

function bearer(authorization?: string): string {
  const [scheme, token] = (authorization ?? '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) throw new UnauthorizedException('Missing authorization');
  return token;
}

async function mapped<T>(work: () => Promise<T>): Promise<T> {
  return rethrowAs(() => work(), [
    on(OnboardingValidationError, (e) => new BadRequestException(e.message)),
    on(InstallerNotFoundError, (e) => new NotFoundException(e.message)),
    on(InstallerStateError, (e) => new ConflictException(e.message)),
    on(EmailTakenError, (e) => new ConflictException(e.message)),
    on(ForbiddenError, () => new ForbiddenException()),
  ]);
}

function statusFilter(value?: string): InstallerStatus | undefined {
  if (!value) return undefined;
  if (!(INSTALLER_STATUSES as readonly string[]).includes(value)) {
    throw new BadRequestException(`status must be one of: ${INSTALLER_STATUSES.join(', ')}`);
  }
  return value as InstallerStatus;
}

const AVAILABILITIES: readonly InstallerAvailability[] = ['available', 'at_capacity', 'unavailable', 'not_onboarded'];

function availabilityFilter(value?: string): InstallerAvailability | undefined {
  if (!value) return undefined;
  if (!(AVAILABILITIES as readonly string[]).includes(value)) {
    throw new BadRequestException(`availability must be one of: ${AVAILABILITIES.join(', ')}`);
  }
  return value as InstallerAvailability;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function partnerFilter(value?: string): string | undefined {
  if (!value) return undefined;
  if (!UUID.test(value)) throw new BadRequestException('partnerId must be a device partner id');
  return value;
}

function dateParam(name: string, value?: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new BadRequestException(`${name} must be an ISO date`);
  return date;
}

function numeric(value?: string): number | undefined {
  const parsed = Number(value);
  return value && Number.isFinite(parsed) ? parsed : undefined;
}

const ok = (data: unknown, message = 'success') => ({ status: true, message, data });

@ApiTags('System installers')
@ApiBearerAuth()
@Portals('admin')
@Controller('system/installers')
export class SystemInstallersController {
  constructor(@Inject(ManageInstallersUseCases) private readonly installers: ManageInstallersUseCases) {}

  @Get()
  @Requires('admin.installers.read')
  @ApiOperation({ summary: 'Installers with counters, availability and workload' })
  @ApiQuery({ name: 'search', required: false, description: 'Name, code, email or service area' })
  @ApiQuery({ name: 'status', required: false, enum: INSTALLER_STATUSES })
  @ApiQuery({ name: 'partnerId', required: false })
  @ApiQuery({ name: 'kycStatus', required: false, description: "KYC status; not_started matches installers with no KYC record" })
  @ApiQuery({ name: 'availability', required: false, enum: ['available', 'at_capacity', 'unavailable', 'not_onboarded'] })
  @ApiQuery({ name: 'createdFrom', required: false, description: 'ISO date-time, inclusive' })
  @ApiQuery({ name: 'createdTo', required: false, description: 'ISO date-time, inclusive' })
  @ApiQuery({ name: 'lastActivityFrom', required: false, description: 'ISO date-time, inclusive' })
  @ApiQuery({ name: 'lastActivityTo', required: false, description: 'ISO date-time, inclusive' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async list(
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
    @Query('partnerId') partnerId?: string,
    @Query('kycStatus') kycStatus?: string,
    @Query('availability') availability?: string,
    @Query('createdFrom') createdFrom?: string,
    @Query('createdTo') createdTo?: string,
    @Query('lastActivityFrom') lastActivityFrom?: string,
    @Query('lastActivityTo') lastActivityTo?: string,
  ) {
    const query = {
      search,
      status: statusFilter(status),
      partnerId: partnerFilter(partnerId),
      kycStatus: kycStatus || undefined,
      availability: availabilityFilter(availability),
      createdFrom: dateParam('createdFrom', createdFrom),
      createdTo: dateParam('createdTo', createdTo),
      lastActivityFrom: dateParam('lastActivityFrom', lastActivityFrom),
      lastActivityTo: dateParam('lastActivityTo', lastActivityTo),
      page: numeric(page),
      limit: numeric(limit),
    };
    return ok(await mapped(() => this.installers.list(bearer(authorization), query)));
  }

  @Get('reports')
  @Requires('admin.installers.read')
  @ApiOperation({ summary: 'Reports sent to device partners about their installers, newest first' })
  @ApiQuery({ name: 'installerId', required: false })
  @ApiQuery({ name: 'partnerId', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async reports(
    @Query('installerId') installerId?: string,
    @Query('partnerId') partnerId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const query = { installerId: installerId || undefined, partnerId: partnerId || undefined, page: numeric(page), limit: numeric(limit) };
    return ok(await mapped(() => this.installers.listReports(bearer(authorization), query)));
  }

  @Get(':id')
  @Requires('admin.installers.read')
  @ApiOperation({ summary: 'One installer' })
  async get(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.installers.get(bearer(authorization), id)));
  }

  @Post()
  @Requires('admin.installers.manage')
  @ApiOperation({ summary: 'Add an installer and email their invite to the installer portal' })
  async create(@Body() body: CreateInstallerDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.installers.create(bearer(authorization), body)), 'Installer invited');
  }

  @Patch(':id')
  @Requires('admin.installers.manage')
  @ApiOperation({ summary: "Edit an installer's details; the email cannot change" })
  async update(@Param('id') id: string, @Body() body: UpdateInstallerDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.installers.update(bearer(authorization), id, body)), 'Installer updated');
  }

  @Post(':id/report')
  @Requires('admin.installers.manage')
  @ApiOperation({ summary: "Report an installer to their device partner: reason and details" })
  async report(@Param('id') id: string, @Body() body: ReportInstallerDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.installers.reportToPartner(bearer(authorization), id, body)), 'Installer reported');
  }

  @Post(':id/suspend')
  @Requires('admin.installers.manage')
  @ApiOperation({ summary: 'Suspend an installer; their sessions end and a pending invite is withdrawn; jobs.reassigned went to the next installer, jobs.noInstaller wait for a hand pick, jobs.underWay and jobs.failed stay for FleetPro support' })
  async suspend(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.installers.suspend(bearer(authorization), id)), 'Installer suspended');
  }

  @Post(':id/reactivate')
  @Requires('admin.installers.manage')
  @ApiOperation({ summary: 'Reactivate a suspended installer, or re-invite one who never accepted' })
  async reactivate(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.installers.reactivate(bearer(authorization), id)), 'Installer reactivated');
  }

  @Post(':id/resend-invite')
  @Requires('admin.installers.manage')
  @ApiOperation({ summary: 'Send an invited installer a new invite link' })
  async resendInvite(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.installers.resendInvite(bearer(authorization), id)), 'Invite resent');
  }
}
