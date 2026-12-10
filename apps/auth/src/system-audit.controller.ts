import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  Query,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { escapeCsvValue } from '@shared/csv';
import { ActivityLogService } from './activity-log.service';
import type { AuditLogQuery } from './activity-log.types';
import {
  GetAuditFilterOptionsUseCase,
  ListAuditLogUseCase,
  VerifyAuditChainsUseCase,
  type AuditLogRow,
} from './audit-log.use-cases';
import {
  AUDIT_VIEW_CATEGORIES,
  isAuditCategory,
  isAuditOutcome,
  isAuditSeverity,
} from './audit-classification';
import { BaseAuthController } from './base.controller';
import { ForbiddenError } from './contexts/auth/session';
import { Portals, OnResource } from '@shared/access';

@ApiTags('System Audit')
@Portals('admin')
@OnResource('admin.audit')
@Controller('system/audit-log')
export class SystemAuditController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(ListAuditLogUseCase) private readonly listAuditLog: ListAuditLogUseCase,
    @Inject(GetAuditFilterOptionsUseCase) private readonly filterOptions: GetAuditFilterOptionsUseCase,
    @Inject(VerifyAuditChainsUseCase) private readonly verifyChains: VerifyAuditChainsUseCase,
  ) {
    super(activityLogService);
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cross-tenant audit log',
    description:
      'The platform-wide audit trail, newest first. Every tenant, not only the system tenant.',
  })
  @ApiQuery({ name: 'id', required: false, type: String, description: 'One entry, for a deep link' })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'tenantId', required: false, type: String })
  @ApiQuery({ name: 'actor', required: false, type: String, description: 'Id, name or email' })
  @ApiQuery({ name: 'action', required: false, type: String })
  @ApiQuery({ name: 'resourceType', required: false, type: String })
  @ApiQuery({ name: 'source', required: false, type: String, description: 'The recording service' })
  @ApiQuery({ name: 'from', required: false, type: String })
  @ApiQuery({ name: 'to', required: false, type: String })
  @ApiQuery({ name: 'view', required: false, enum: Object.keys(AUDIT_VIEW_CATEGORIES), description: 'A tab: a set of categories' })
  @ApiQuery({ name: 'category', required: false, type: String, description: 'security | sim | kyc | billing | webhook | api_key | tenant | device | other' })
  @ApiQuery({ name: 'severity', required: false, type: String, description: 'info | low | medium | high | critical' })
  @ApiQuery({ name: 'outcome', required: false, type: String, description: 'success | failure' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'At most 500' })
  @ApiQuery({ name: 'offset', required: false, type: Number, description: 'Rows to skip, newest first' })
  @ApiOkResponse({ description: 'Audit entries; total counts every match' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Caller is not permitted to view the platform audit log' })
  async list(@Query() query: Record<string, string>, @Headers('authorization') authorization?: string) {
    const accessToken = this.requireToken(authorization);
    try {
      return await this.listAuditLog.execute(accessToken, toFilters(query));
    } catch (error) {
      this.rethrowAuditError(error);
      throw error;
    }
  }

  @Get('filters')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Audit filter options',
    description:
      'Tenants, actions, resource types, services, categories, severities and outcomes present in the trail.',
  })
  @ApiOkResponse({ description: 'Filter options' })
  async filters(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireToken(authorization);
    try {
      return await this.filterOptions.execute(accessToken);
    } catch (error) {
      this.rethrowAuditError(error);
      throw error;
    }
  }

  @Get('verify')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Verify the audit chains',
    description:
      'Recomputes every tenant hash chain and reports the first break in any of them. What makes "immutable" checkable rather than a label.',
  })
  @ApiOkResponse({ description: 'Chain verification result' })
  async verify(@Headers('authorization') authorization?: string) {
    const accessToken = this.requireToken(authorization);
    try {
      return await this.verifyChains.execute(accessToken);
    } catch (error) {
      this.rethrowAuditError(error);
      throw error;
    }
  }

  @Get('export')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Export the audit log as CSV',
    description: 'Every row matching the same filters as the list, streamed.',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV file' })
  async export(
    @Res({ passthrough: false }) res: any,
    @Query() query: Record<string, string>,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireToken(authorization);
    const batches = this.listAuditLog.allRows(accessToken, { ...toFilters(query), offset: undefined });
    let first: IteratorResult<AuditLogRow[]>;
    try {
      first = await batches.next();
    } catch (error) {
      this.rethrowAuditError(error);
      throw error;
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=audit-log.csv');
    res.write(AUDIT_CSV_COLUMNS.join(','));
    if (!first.done) res.write(csvLines(first.value));
    for await (const rows of batches) res.write(csvLines(rows));
    res.end();
  }

  private requireToken(authorization?: string): string {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return accessToken;
  }

  private rethrowAuditError(error: unknown): void {
    this.rethrowInvalidAccessToken(error);
    if (error instanceof ForbiddenError) throw new ForbiddenException(error.message);
  }
}

function toFilters(query: Record<string, string>): AuditLogQuery {
  return {
    categories: parseCategories(query['view'], query['category']),
    severity: parseEnum(query['severity'], isAuditSeverity, 'severity'),
    outcome: parseEnum(query['outcome'], isAuditOutcome, 'outcome'),
    offset: parseLimit(query['offset']),
    id: query['id'] || undefined,
    search: query['search'],
    tenantId: query['tenantId'],
    actor: query['actor'],
    action: query['action'],
    entityType: query['resourceType'],
    service: query['source'],
    from: parseDate(query['from'], 'from'),
    to: parseDate(query['to'], 'to'),
    limit: parseLimit(query['limit']),
  };
}

/** A tab narrows to its categories; a category filter inside a tab narrows further. */
function parseCategories(view: string | undefined, category: string | undefined) {
  const picked = parseEnum(category, isAuditCategory, 'category');
  if (!view || view === 'all') return picked ? [picked] : undefined;
  const inView = AUDIT_VIEW_CATEGORIES[view];
  if (!inView) throw new BadRequestException('view must be all, security or sim');
  if (!picked) return [...inView];
  return inView.includes(picked) ? [picked] : [];
}

function parseEnum<T extends string>(raw: string | undefined, is: (value: unknown) => value is T, field: string): T | undefined {
  if (!raw) return undefined;
  if (!is(raw)) throw new BadRequestException(`${field} is not a known value`);
  return raw;
}

function parseDate(raw: string | undefined, field: string): Date | undefined {
  if (!raw) return undefined;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`${field} must be a valid date`);
  }
  return parsed;
}

function parseLimit(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

const AUDIT_CSV_COLUMNS = [
  'occurredAt',
  'actorName',
  'actorEmail',
  'actorId',
  'actorRole',
  'action',
  'resourceType',
  'resourceId',
  'tenantId',
  'tenantName',
  'ipAddress',
  'location',
  'device',
  'source',
  'category',
  'severity',
  'outcome',
  'summary',
] as const;

function csvLines(rows: AuditLogRow[]): string {
  return rows
    .map((row) => '\n' + AUDIT_CSV_COLUMNS.map((column) => escapeCsvValue(row[column])).join(','))
    .join('');
}
