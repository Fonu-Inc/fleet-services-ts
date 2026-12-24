import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  Inject,
  Query,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Portals, Requires, SignedIn } from '@shared/access';
import { ActivityLogService } from './activity-log.service';
import { AUDIT_VERBS, isAuditVerb } from './audit-verb';
import { actorRules, BaseAuthController } from './base.controller';
import { exportTimeZone } from './readable-csv';
import { TenantAuditLogUseCases, type TenantAuditFilters } from './tenant-audit-log.use-cases';
import { rethrowAs } from '@shared/errors';

const FILTER_QUERIES = [
  { name: 'search', description: 'Free text over action, category, record, details and the actor name or email' },
  { name: 'verb', description: `One of ${AUDIT_VERBS.join(', ')}, read off the action` },
  { name: 'entityType', description: 'Category: one of the values the list returns in categories' },
  { name: 'from', description: 'ISO date-time, inclusive' },
  { name: 'to', description: 'ISO date-time, inclusive' },
];

function FilterQueries(): MethodDecorator {
  return (target, key, descriptor) => {
    for (const query of FILTER_QUERIES) {
      ApiQuery({ ...query, required: false, type: String })(target, key, descriptor);
    }
  };
}

/** Settings → Audit Log: the caller's own tenant, filtered and counted in the database. */
@ApiTags('Auth')
@Portals('tenant')
@SignedIn()
@Controller('activity-log')
export class TenantAuditLogController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(TenantAuditLogUseCases) private readonly audit: TenantAuditLogUseCases,
  ) {
    super(activityLogService);
  }

  @Requires('tenant.activity.read')
  @Get('events')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Audit events, a page at a time, with totals',
    description:
      'Newest first. total and counts (create / update / delete) cover every page of the same filters; categories lists every category in the log.',
  })
  @FilterQueries()
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Up to 100; 20 by default' })
  @ApiOkResponse({ description: '{ items, total, page, limit, counts: { create, update, delete }, categories }. Each item carries verb, entityLabel (a readable record name from its metadata or null), recordLabel (the record\'s current name: vehicle make, model and plate, driver or person name, an alert by its vehicle; else entityLabel), references (metadata keys holding another record\'s id, each { type: vehicle | driver | user, id, label }), systemActor (true when the platform recorded it with no person behind it), ipAddress and device (from the recorded user agent), both null when not recorded. Message delivery bookkeeping is left out of items, totals, counts and categories.' })
  @ApiBadRequestResponse({ description: 'An unknown verb or a date that does not parse' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view activity logs' })
  async events(@Query() query: Record<string, string>, @Headers('authorization') authorization?: string) {
    const accessToken = this.requireAccessToken(authorization);
    return rethrowAs(() => this.audit.list(accessToken, toFilters(query), {
      page: positiveNumber(query['page']),
      limit: positiveNumber(query['limit']),
    }), actorRules);
  }

  @Requires('tenant.activity.read')
  @Get('report')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Audit report as CSV',
    description:
      'The same filters as the events list, up to 5000 rows, newest first. Readable columns: local date and time, user name and email, role, action, activity, category, details.',
  })
  @FilterQueries()
  @ApiQuery({ name: 'timezone', required: false, type: String, description: 'IANA zone for the dates; Africa/Lagos by default' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV file' })
  @ApiBadRequestResponse({ description: 'An unknown verb or a date that does not parse' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view activity logs' })
  async report(
    @Res({ passthrough: false }) res: any,
    @Query() query: Record<string, string>,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    await rethrowAs(async () => {
      const filters = toFilters(query);
      const { csv, rows, viewer } = await this.audit.report(accessToken, filters, exportTimeZone(query['timezone']));
      await this.tryRecordActivity({
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        actorRole: viewer.role,
        actorName: viewer.profile?.fullName ?? null,
        actorEmail: viewer.email,
        service: 'auth',
        action: 'audit_log.report.generated',
        entityType: 'audit_log',
        entityId: 'report',
        summary: `Audit report generated (${rows} events)`,
        metadata: { rows, ...query },
      });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename=audit-report-${new Date().toISOString().slice(0, 10)}.csv`);
      res.send(csv);
    }, actorRules);
  }

}

function toFilters(query: Record<string, string>): TenantAuditFilters {
  const verb = query['verb']?.trim();
  if (verb && !isAuditVerb(verb)) {
    throw new BadRequestException({ message: `verb must be one of: ${AUDIT_VERBS.join(', ')}`, field: 'verb' });
  }
  return {
    search: query['search']?.trim() || undefined,
    verb: verb ? (verb as TenantAuditFilters['verb']) : undefined,
    entityType: query['entityType']?.trim() || undefined,
    from: parseDate(query['from'], 'from'),
    to: parseDate(query['to'], 'to'),
  };
}

function parseDate(raw: string | undefined, field: string): Date | undefined {
  if (!raw) return undefined;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException({ message: `${field} must be a valid date`, field });
  }
  return parsed;
}

function positiveNumber(raw: string | undefined): number | undefined {
  const parsed = Number(raw);
  return raw && Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
