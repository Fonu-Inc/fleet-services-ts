import {
  Res,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  BadRequestException,
  Post,
  Inject,
  Headers,
  StreamableFile,
  Query,
  GoneException,
  BadGatewayException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiOkResponse,
  ApiTags,
  ApiProduces,
  ApiNotFoundResponse,
  ApiBearerAuth,
  ApiOperation,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { BodyOrDataPipe } from './body-or-data.pipe';
import {
  GetTenantAuditLogUseCase,
  GetTenantDocumentsUseCase,
  GetTenantResourceUseCase,
  isTenantResourceTab,
  TENANT_RESOURCE_TABS,
  TenantDocumentNotFoundError,
} from './system-tenant-detail.use-cases';
import { ApplicationDocumentLinkUnavailableError } from '@auth/onboarding/application/use-cases/review-onboarding-application.use-cases';
import { CreateTenantExportDto } from './dto/create-tenant-export.dto';
import {
  DownloadTenantExportUseCase,
  InvalidTenantExportError,
  ListTenantExportsUseCase,
  RequestTenantExportUseCase,
  TenantExportNotFoundError,
  TenantExportUnavailableError,
} from './tenant-data-export.use-cases';
import { SystemTenantNotFoundError } from './get-system-tenant.use-case';
import { Portals, OnResource } from '@shared/access';
import { on, rethrowAs } from '@shared/errors';

const tenantNotFoundRules = [
  ...accessTokenRules,
  on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
];

const exportRules = [
  ...accessTokenRules,
  on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
  on(TenantExportNotFoundError, (e) => new NotFoundException(e.message)),
  on(InvalidTenantExportError, (e) => new BadRequestException(e.message)),
  on(TenantExportUnavailableError, (e) => new GoneException(e.message)),
];

@ApiTags('System Tenants')
@Portals('admin')
@OnResource('admin.tenants')
@Controller('system/tenants')
export class SystemTenantRecordsController extends BaseAuthController {
  constructor(
    @Inject(GetTenantResourceUseCase) private readonly getTenantResourceUseCase: GetTenantResourceUseCase,
    @Inject(GetTenantDocumentsUseCase) private readonly getTenantDocumentsUseCase: GetTenantDocumentsUseCase,
    @Inject(GetTenantAuditLogUseCase) private readonly getTenantAuditLogUseCase: GetTenantAuditLogUseCase,
    @Inject(RequestTenantExportUseCase) private readonly requestTenantExportUseCase: RequestTenantExportUseCase,
    @Inject(ListTenantExportsUseCase) private readonly listTenantExportsUseCase: ListTenantExportsUseCase,
    @Inject(DownloadTenantExportUseCase) private readonly downloadTenantExportUseCase: DownloadTenantExportUseCase,
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
  ) {
    super(activityLogService);
  }

  @Post(':tenantId/exports')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Export a tenant data',
    description:
      'Builds CSV files from the tenant records and keeps them for 7 days. One scope gives one CSV, all gives one zip. The result says ready or failed.',
  })
  @ApiCreatedResponse({ description: 'The export job' })
  @ApiBadRequestResponse({ description: 'Unknown scope' })
  @ApiNotFoundResponse({ description: 'Tenant not found' })
  async requestTenantExport(
    @Param('tenantId') tenantId: string,
    @Body(BodyOrDataPipe) payload: CreateTenantExportDto,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const result = await this.requestTenantExportUseCase.execute(accessToken, tenantId, payload?.scope);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.tenant.export_requested',
        entityType: 'tenant',
        entityId: tenantId,
        summary: `Data export ${result.data.status}`,
        metadata: {
          exportId: result.data.id,
          scope: result.data.scope,
          status: result.data.status,
          rowCounts: result.data.rowCounts,
        },
      });
      return result;
    }, exportRules);
  }

  @Get(':tenantId/exports')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List tenant data exports', description: 'The twenty most recent exports for the tenant.' })
  @ApiOkResponse({ description: 'The export jobs' })
  async listTenantExports(
    @Param('tenantId') tenantId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.listTenantExportsUseCase.execute(accessToken, tenantId), exportRules);
  }

  @Get(':tenantId/exports/:exportId/download')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Download a tenant data export',
    description: 'Streams the file to the signed-in system admin. There is no public link.',
  })
  @ApiProduces('text/csv', 'application/zip')
  @ApiOkResponse({ description: 'The export file', schema: { type: 'string', format: 'binary' } })
  @ApiNotFoundResponse({ description: 'Export not found' })
  async downloadTenantExport(
    @Param('tenantId') tenantId: string,
    @Param('exportId') exportId: string,
    @Res({ passthrough: true }) response: { setHeader(name: string, value: string): void },
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(async () => {
      const file = await this.downloadTenantExportUseCase.execute(accessToken, tenantId, exportId);
      await this.tryRecordActivityFromAccessToken(accessToken, {
        service: 'auth',
        action: 'system.tenant.export_downloaded',
        entityType: 'tenant',
        entityId: tenantId,
        summary: 'Data export downloaded',
        metadata: { exportId, scope: file.job.scope, fileName: file.job.fileName },
      });
      response.setHeader('Content-Type', file.contentType);
      response.setHeader('Content-Disposition', `attachment; filename="${file.job.fileName}"`);
      response.setHeader('Cache-Control', 'no-store');
      return new StreamableFile(file.body);
    }, exportRules);
  }

  @Get(':tenantId/resources/:tab')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'A tenant resource tab',
    description:
      'Vehicles, drivers, devices or SIMs for the tenant drawer, with the plan limit for the usage bar. Capped at 25 rows.',
  })
  @ApiOkResponse({ description: 'The resource rows and usage' })
  @ApiBadRequestResponse({ description: 'Unknown tab' })
  async getTenantResource(
    @Param('tenantId') tenantId: string,
    @Param('tab') tab: string,
    @Query('planCode') planCode?: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);
    if (!isTenantResourceTab(tab)) {
      throw new BadRequestException(`tab must be one of: ${TENANT_RESOURCE_TABS.join(', ')}`);
    }

    return rethrowAs(() => this.getTenantResourceUseCase.execute(
      accessToken,
      tenantId,
      tab,
      planCode ?? null,
    ), tenantNotFoundRules);
  }

  @Get(':tenantId/documents')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Documents a tenant submitted at onboarding',
    description: 'The Documents tab. Read from the onboarding application the tenant was approved from.',
  })
  @ApiOkResponse({ description: 'Submitted documents' })
  async getTenantDocuments(
    @Param('tenantId') tenantId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getTenantDocumentsUseCase.execute(accessToken, tenantId), tenantNotFoundRules);
  }

  @Get(':tenantId/documents/:documentId/link')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'A fresh link to one tenant document',
    description:
      'Short-lived inline and download links for a document on the Documents tab. Back-office staff get links only for the customers they look after.',
  })
  @ApiOkResponse({ description: 'Document link returned' })
  @ApiNotFoundResponse({ description: '"Tenant not found" or "Document not found"' })
  async getTenantDocumentLink(
    @Param('tenantId') tenantId: string,
    @Param('documentId') documentId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return rethrowAs(() => this.getTenantDocumentsUseCase.link(accessToken, tenantId, documentId), [
      ...accessTokenRules,
      on(SystemTenantNotFoundError, (e) => new NotFoundException(e.message)),
      on(TenantDocumentNotFoundError, (e) => new NotFoundException(e.message)),
      on(ApplicationDocumentLinkUnavailableError, (e) => new BadGatewayException(e.message)),
    ]);
  }

  @Get(':tenantId/audit-log')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Recent activity for one tenant',
    description: 'The Audit Log tab. The ten most recent entries.',
  })
  @ApiOkResponse({ description: 'Recent activity' })
  async getTenantAuditLog(
    @Param('tenantId') tenantId: string,
    @Headers('authorization') authorization?: string,
  ) {
    const accessToken = this.requireAccessToken(authorization);

    return this.withAccessToken(() => this.getTenantAuditLogUseCase.execute(accessToken, tenantId));
  }
}
