import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { uploadLimits } from '@shared/http';
import { INSTALLATION_ORDER_STATUSES } from './contexts/installation/domain/installation-order';
import { MAX_INSTALLER_PHOTO_BYTES } from './contexts/installation/domain/installer-photo';
import {
  InstallerJobsUseCases,
  type JobScope,
} from './contexts/installation/application/use-cases/installer-jobs.use-cases';
import {
  HISTORY_EXPORT_CAP,
  HISTORY_EXPORT_COLUMNS,
} from './contexts/installation/application/use-cases/support/installation-history-export';
import { InstallerProfileUseCases } from './contexts/installation/application/use-cases/installer-profile.use-cases';
import type { UploadedDocumentFile } from './contexts/onboarding/domain/onboarding-document-file';
import { UpdateInstallerProfileDto } from './dto/installer-portal.dto';
import { bearer, jobStatusFilter, mapped, numeric, ok } from './installation-http';
import { InstallerErrors, InvalidInstallerBody, JOB_NOT_FOUND } from './installer-openapi';
import { InstallerProfileResponse } from './dto/installer-settings-response.dto';
import { ApiErrorResponse } from './dto/api-error.dto';
import {
  InstallerDashboardResponse,
  InstallerJobDetailResponse,
  InstallerJobPageResponse,
  InstallerOptionsResponse,
} from './dto/installer-job-response.dto';

const SCOPES: readonly JobScope[] = ['active', 'history', 'all'];
const SEARCH_FIELDS = 'Contained in the job number (FL-2201 or 2201), company name, address, city, state or a vehicle registration on the job';
const PROFILE_ERRORS =
  '"firstName must be between 1 and 60 characters" (likewise lastName), "Phone number must be a valid Nigerian mobile number", "State must be a Nigerian state or FCT", or "City must not contain digits or symbols".';
const DATE_ERRORS = '"completedFrom must be a date (YYYY-MM-DD)" (likewise completedTo)';

type CsvResponse = { setHeader(name: string, value: string): void };

function scopeFilter(value?: string): JobScope | undefined {
  if (!value) return undefined;
  if (!SCOPES.includes(value as JobScope)) throw new BadRequestException(`scope must be one of: ${SCOPES.join(', ')}`);
  return value as JobScope;
}

/** The installer's own jobs and profile. Another installer's job answers as a missing one. */
@ApiTags('Installer portal')
@ApiBearerAuth()
@Portals('installer')
@OnResource('installer.jobs')
@Controller('installer')
export class InstallerPortalController {
  constructor(
    @Inject(InstallerJobsUseCases) private readonly jobs: InstallerJobsUseCases,
    @Inject(InstallerProfileUseCases) private readonly profile: InstallerProfileUseCases,
  ) {}

  @Get('dashboard')
  @ApiOperation({
    summary: "Counters, offers, today's and upcoming jobs, monthly activity and recent events, in Lagos time",
    description: 'With from/to the counters cover jobs booked in the window and jobs completed or cancelled in it, and activityOverTime spans its months. successRate is completed out of completed and cancelled.',
  })
  @ApiQuery({ name: 'from', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'to', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiOkResponse({ description: 'The dashboard', type: InstallerDashboardResponse })
  @InstallerErrors()
  async dashboard(@Query('from') from?: string, @Query('to') to?: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.jobs.dashboard(bearer(authorization), { from: from || undefined, to: to || undefined })));
  }

  @Get('activity')
  @ApiOperation({ summary: 'My job events (accepted, started, issue reported, completed, cancelled) in a window, newest first' })
  @ApiQuery({ name: 'from', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'to', required: false, description: 'YYYY-MM-DD Lagos day, inclusive' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 20, at most 100' })
  @InstallerErrors()
  async activity(
    @Query('from') from?: string, @Query('to') to?: string, @Query('page') page?: string, @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const query = { from: from || undefined, to: to || undefined, page: numeric(page), limit: numeric(limit) };
    return ok(await mapped(() => this.jobs.activity(bearer(authorization), query)));
  }

  @Get('options')
  @ApiOperation({ summary: 'Checklist definition, evidence categories, support categories, tips, priorities and ticket statuses' })
  @ApiOkResponse({ description: 'The options', type: InstallerOptionsResponse })
  @InstallerErrors()
  async options(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.jobs.options(bearer(authorization))));
  }

  @Get('jobs')
  @ApiOperation({
    summary: 'Open jobs, or completed and cancelled ones with scope=history, with the page counters',
    description: 'Offers: status=assigned. Issues Reported: status=issue_reported.',
  })
  @ApiQuery({ name: 'scope', required: false, enum: SCOPES, description: 'active (default): every status but completed and cancelled; history: completed and cancelled; all: every status' })
  @ApiQuery({
    name: 'status', required: false,
    description: `One or more of ${INSTALLATION_ORDER_STATUSES.join(', ')}, comma-separated. Narrows the scope when one is given; without scope they list across both. status=assigned adds offerSummary.`,
  })
  @ApiQuery({ name: 'search', required: false, description: SEARCH_FIELDS })
  @ApiQuery({ name: 'completedFrom', required: false, description: 'YYYY-MM-DD' })
  @ApiQuery({ name: 'completedTo', required: false, description: 'YYYY-MM-DD' })
  @ApiQuery({ name: 'scheduledFrom', required: false, description: 'YYYY-MM-DD booked Lagos day, inclusive' })
  @ApiQuery({ name: 'scheduledTo', required: false, description: 'YYYY-MM-DD booked Lagos day, inclusive' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false, description: 'Default 20, at most 100' })
  @ApiOkResponse({ description: 'Page of jobs, soonest first; history by completion or cancellation, newest first', type: InstallerJobPageResponse })
  @ApiErrorResponse(400, `"scope must be one of: active, history, all", "status must be one of: <statuses>", or ${DATE_ERRORS}.`)
  @InstallerErrors()
  async list(
    @Query('scope') scope?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('completedFrom') completedFrom?: string,
    @Query('completedTo') completedTo?: string,
    @Query('scheduledFrom') scheduledFrom?: string,
    @Query('scheduledTo') scheduledTo?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const query = {
      scheduledFrom: scheduledFrom || undefined,
      scheduledTo: scheduledTo || undefined,
      scope: scopeFilter(scope),
      statuses: status ? status.split(',').flatMap((s) => jobStatusFilter(s.trim()) ?? []) : undefined,
      search,
      completedFrom,
      completedTo,
      page: numeric(page),
      limit: numeric(limit),
    };
    return ok(await mapped(() => this.jobs.list(bearer(authorization), query)));
  }

  @Get('jobs/export')
  @ApiOperation({
    summary: 'Installation History as CSV',
    description: `The completed jobs the history tab lists, newest completion first, capped at ${HISTORY_EXPORT_CAP} rows. Completion Date (YYYY-MM-DD) and Time (HH:mm, 24-hour) are written in timezone.`,
  })
  @ApiQuery({ name: 'search', required: false, description: SEARCH_FIELDS })
  @ApiQuery({ name: 'completedFrom', required: false, description: 'YYYY-MM-DD, Lagos day' })
  @ApiQuery({ name: 'completedTo', required: false, description: 'YYYY-MM-DD, Lagos day, inclusive' })
  @ApiQuery({ name: 'timezone', required: false, description: 'IANA time zone, default Africa/Lagos', example: 'Africa/Lagos' })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description: `CSV with the columns ${HISTORY_EXPORT_COLUMNS.join(', ')}. Text starting with =, +, -, @ is prefixed with an apostrophe.`,
    schema: { type: 'string', format: 'binary' },
  })
  @ApiErrorResponse(400, `${DATE_ERRORS}, or "timezone must be an IANA time zone, such as Africa/Lagos".`)
  @InstallerErrors()
  async exportHistory(
    @Res({ passthrough: true }) response: CsvResponse,
    @Query('search') search?: string,
    @Query('completedFrom') completedFrom?: string,
    @Query('completedTo') completedTo?: string,
    @Query('timezone') timezone?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const query = { search, completedFrom, completedTo, timezone };
    const csv = await mapped(() => this.jobs.exportHistory(bearer(authorization), query));
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', 'attachment; filename="installation-history.csv"');
    return new StreamableFile(Buffer.from(csv, 'utf8'));
  }

  @Get('jobs/:jobId')
  @ApiOperation({ summary: 'Customer and site, each unit, the checklist, evidence, notes, completion summary and allowed actions' })
  @ApiOkResponse({ description: 'The job', type: InstallerJobDetailResponse })
  @InstallerErrors(JOB_NOT_FOUND)
  async detail(@Param('jobId') jobId: string, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.jobs.detail(bearer(authorization), jobId)));
  }

  @Get('profile')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Personal details and the read-only installer record' })
  @ApiOkResponse({ description: 'The profile', type: InstallerProfileResponse })
  @InstallerErrors()
  async getProfile(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.profile.get(bearer(authorization))));
  }

  @Patch('profile')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Update name, phone, state, city and local government area (lga)' })
  @ApiOkResponse({ description: 'The updated profile', type: InstallerProfileResponse })
  @InvalidInstallerBody(PROFILE_ERRORS)
  @InstallerErrors()
  async updateProfile(@Body() body: UpdateInstallerProfileDto, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.profile.update(bearer(authorization), body)), 'Profile updated');
  }

  @Post('profile/photo')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Upload a profile photo: JPG or PNG, up to 2 MB' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_INSTALLER_PHOTO_BYTES)))
  @ApiCreatedResponse({ description: 'The profile with the new photo', type: InstallerProfileResponse })
  @ApiErrorResponse(400, '"Missing photo", "Photo must be 2MB or smaller", "Photo must be a JPG or PNG image", or "Photo rejected: <reason>".')
  @ApiErrorResponse(413, 'The photo is over 2 MB: { statusCode: 413, message: "File too large", error: "Payload Too Large" }')
  @InstallerErrors()
  async uploadPhoto(@UploadedFile() file?: UploadedDocumentFile, @Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.profile.uploadPhoto(bearer(authorization), file)), 'Photo updated');
  }

  @Delete('profile/photo')
  @OnResource('installer.profile')
  @ApiOperation({ summary: 'Remove the profile photo; the profile comes back with photoUrl null' })
  @ApiOkResponse({ description: 'The profile without a photo', type: InstallerProfileResponse })
  @InstallerErrors()
  async removePhoto(@Headers('authorization') authorization?: string) {
    return ok(await mapped(() => this.profile.removePhoto(bearer(authorization))), 'Photo removed');
  }
}
