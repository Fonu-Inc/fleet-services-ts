import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { OnResource, Portals } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';
import { ActivityLogService } from './activity-log.service';
import { actorRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import { UsageQueryUnavailableError } from './contexts/platform-usage';
import {
  IngestIpDto,
  InvoiceFiltersDto,
  ProviderInvoiceDto,
  ReconcileDto,
  ReverseUsageEventDto,
  UsageEventListQueryDto,
  UsageExportQueryDto,
  UsageTotalsQueryDto,
} from './dto/platform-usage.dto';
import {
  PlatformUsageAdminUseCases,
  PlatformUsageInputError,
  PlatformUsageNotFoundError,
} from './platform-usage-admin.use-cases';
import { exportTimeZone } from './readable-csv';

const rules = [
  ...actorRules,
  on(PlatformUsageInputError, (e) => new BadRequestException(e.message)),
  on(PlatformUsageNotFoundError, (e) => new NotFoundException(e.message)),
  on(UsageQueryUnavailableError, (e) => new ServiceUnavailableException(e.message)),
];

function filtersOf(query: UsageEventListQueryDto | UsageTotalsQueryDto | UsageExportQueryDto) {
  return {
    from: query.from,
    to: query.to,
    tenantId: query.tenantId,
    licencePeriodId: query.licencePeriodId,
    kind: query.kind,
    provider: query.provider,
    actorId: query.actorId,
    reasonCode: query.reasonCode,
    linkedType: query.linkedType,
    linkedId: query.linkedId,
    outcome: query.outcome,
    paidFrom: query.paidFrom,
  };
}

const ok = <T>(data: T) => ({ status: true, message: 'success', data });

@ApiTags('Platform Costs')
@Portals('admin')
@OnResource('admin.platform_costs')
@Controller('system/platform-usage')
export class SystemPlatformUsageController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) protected readonly activityLogService: ActivityLogService,
    @Inject(PlatformUsageAdminUseCases) private readonly usage: PlatformUsageAdminUseCases,
  ) {
    super(activityLogService);
  }

  @Get('events')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Platform cost events, newest first' })
  @ApiOkResponse()
  async events(@Query() query: UsageEventListQueryDto, @Headers('authorization') authorization?: string) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(async () => ok(await this.usage.list(token, filtersOf(query), query.page, query.limit)), rules);
  }

  @Get('events/:id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'One cost event with its reversals and wallet charge' })
  @ApiOkResponse()
  async event(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(async () => ok(await this.usage.get(token, id)), rules);
  }

  @Post('events/:id/reverse')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Correct an event with a negative row; written to the activity log' })
  @ApiOkResponse()
  async reverse(
    @Param('id') id: string,
    @Body(BodyOrDataPipe) payload: ReverseUsageEventDto,
    @Headers('authorization') authorization?: string,
  ) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(async () => ok(await this.usage.reverse(token, id, payload.reason)), rules);
  }

  @Get('totals')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Counts, units and reconciled cost, grouped',
    description: 'Usage rows only. Net of corrections unless gross=true. Cost covers reconciled months only.',
  })
  @ApiOkResponse()
  async totals(@Query() query: UsageTotalsQueryDto, @Headers('authorization') authorization?: string) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(
      async () =>
        ok({
          rows: await this.usage.totals(token, {
            ...filtersOf(query),
            groupBy: [...new Set(query.groupBy ?? [])],
            interval: query.interval ?? 'none',
            gross: query.gross === true,
          }),
        }),
      rules,
    );
  }

  @Get('export.csv')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export matching cost events' })
  @ApiProduces('text/csv')
  async exportCsv(
    @Query() query: UsageExportQueryDto,
    @Res({ passthrough: true }) res: { set(headers: Record<string, string>): unknown },
    @Headers('authorization') authorization?: string,
  ) {
    const token = this.requireAccessToken(authorization);
    const csv = await rethrowAs(() => this.usage.exportCsv(token, filtersOf(query), exportTimeZone(query.timeZone)), rules);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="platform-costs-${new Date().toISOString().slice(0, 10)}.csv"`,
    });
    return new StreamableFile(Buffer.from(csv, 'utf8'));
  }

  @Get('invoices')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Provider invoices entered' })
  @ApiOkResponse()
  async invoices(@Query() query: InvoiceFiltersDto, @Headers('authorization') authorization?: string) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(async () => ok({ items: await this.usage.invoices(token, query) }), rules);
  }

  @Post('invoices')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Enter a provider invoice for a month' })
  @ApiOkResponse()
  async addInvoice(@Body(BodyOrDataPipe) payload: ProviderInvoiceDto, @Headers('authorization') authorization?: string) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(
      async () =>
        ok(
          await this.usage.addInvoice(token, {
            provider: payload.provider,
            costKind: payload.costKind,
            unitName: payload.unitName,
            month: payload.month,
            invoiceReference: payload.invoiceReference,
            amountKobo: Math.round(payload.amountNaira * 100),
            billedUnits: payload.billedUnits ?? null,
            details: payload.details,
          }),
        ),
      rules,
    );
  }

  @Post('ingest-ips')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Log a tracker ingest IP held for a month' })
  @ApiOkResponse()
  async addIngestIp(@Body(BodyOrDataPipe) payload: IngestIpDto, @Headers('authorization') authorization?: string) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(async () => ok(await this.usage.addIngestIp(token, payload)), rules);
  }

  @Get('reconciliations')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reconciliations run, current and superseded' })
  @ApiOkResponse()
  async reconciliations(@Query() query: InvoiceFiltersDto, @Headers('authorization') authorization?: string) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(async () => ok({ items: await this.usage.reconciliations(token, query) }), rules);
  }

  @Post('reconciliations')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reconcile a provider month',
    description: 'Effective unit cost = invoices / units logged. A re-run supersedes the current one.',
  })
  @ApiOkResponse()
  async reconcile(@Body(BodyOrDataPipe) payload: ReconcileDto, @Headers('authorization') authorization?: string) {
    const token = this.requireAccessToken(authorization);
    return rethrowAs(async () => ok(await this.usage.reconcile(token, payload)), rules);
  }
}
