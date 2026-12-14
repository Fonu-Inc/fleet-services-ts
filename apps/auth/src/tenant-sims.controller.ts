import {
  Res,
  ConflictException,
  Body,
  Controller,
  UseGuards,
  Get,
  NotFoundException,
  Param,
  BadRequestException,
  Post,
  Inject,
  Headers,
  StreamableFile,
  Patch,
  UnauthorizedException,
  Query,
  UploadedFile,
  UseInterceptors,
  Delete,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_CSV_IMPORT_BYTES, uploadLimits } from '@shared/http';
import {
  ApiConsumes,
  ApiOkResponse,
  ApiTags,
  ApiProduces,
  ApiBearerAuth,
  ApiOperation,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { ActivityLogService } from './activity-log.service';
import { accessTokenRules, BaseAuthController } from './base.controller';
import { DuplicateSimIccidError } from '@auth/sims/domain/sim.repository';
import { DeleteTenantSimUseCase } from '@auth/sims/application/use-cases/delete-tenant-sim.use-case';
import {
  DeviceMappingUploadResponse,
  TenantSimDetailResponse,
  TenantSimRequestsListResponse,
  IdResponse,
  CarriersListResponse,
  ImportTenantSimsResponse,
  BundlePlansListResponse,
  TenantSimRequestDetailResponse,
  RequestIdResponse,
  TenantSimsListResponse,
  TenantSimActionResponse,
} from './dto/auth.schema';
import {
  UpdateTenantSimDto,
  ListSimsQueryDto,
  PageQueryDto,
  RegisterTenantSimDto,
  SuspendSimDto,
  SubmitSimRequestDto,
} from './dto/sim-management.dto';
import { ExportTenantSimsUseCase } from '@auth/sims/application/use-cases/export-tenant-sims.use-case';
import { GetDeviceMappingTemplateUseCase } from './get-device-mapping-template.use-case';
import { GetSimImportTemplateUseCase } from '@auth/sims/application/use-cases/get-sim-import-template.use-case';
import { GetTenantSimRequestUseCase } from '@auth/sims/application/use-cases/get-tenant-sim-request.use-case';
import { GetTenantSimUseCase } from '@auth/sims/application/use-cases/get-tenant-sim.use-case';
import { ImportTenantSimsCsvUseCase, CsvParseError } from '@auth/sims/application/use-cases/import-tenant-sims-csv.use-case';
import { ListBundleCatalogUseCase } from './list-bundle-catalog.use-case';
import { ListCarriersUseCase } from './list-carriers.use-case';
import { ListTenantSimRequestsUseCase } from '@auth/sims/application/use-cases/list-tenant-sim-requests.use-case';
import { SimNotFoundError as TenantSimNotFoundError, ListTenantSimsUseCase } from '@auth/sims/application/use-cases/list-tenant-sims.use-case';
import { ReactivateTenantSimUseCase } from '@auth/sims/application/use-cases/reactivate-tenant-sim.use-case';
import { RegisterTenantSimUseCase } from '@auth/sims/application/use-cases/register-tenant-sim.use-case';
import { SubmitTenantSimRequestUseCase } from '@auth/sims/application/use-cases/submit-tenant-sim-request.use-case';
import { SuspendTenantSimUseCase } from '@auth/sims/application/use-cases/suspend-tenant-sim.use-case';
import { UnassignDeviceFromSimUseCase } from '@auth/sims/application/use-cases/unassign-device-from-sim.use-case';
import { UpdateTenantSimUseCase } from '@auth/sims/application/use-cases/update-tenant-sim.use-case';
import { UploadDeviceMappingCsvUseCase } from './upload-device-mapping-csv.use-case';
import { Portals, OnResource } from '@shared/access';
import { OnboardingSettledGuard } from './onboarding-gate';
import { on, rethrowAs } from '@shared/errors';
import { InvalidAccessTokenError } from './contexts/auth/session';

const invalidTokenRule = on(InvalidAccessTokenError, (e) => new UnauthorizedException(e.message));

const tenantSimNotFoundRules = [
  ...accessTokenRules,
  on(TenantSimNotFoundError, (e) => new NotFoundException(e.message)),
];

@ApiTags('SIMs')
@Portals('tenant')
@OnResource('tenant.sims')
@Controller('sims')
export class TenantSimsController extends BaseAuthController {
  constructor(
    @Inject(ActivityLogService) activityLogService: ActivityLogService,
    @Inject(ListTenantSimsUseCase) private readonly listTenantSimsUseCase: ListTenantSimsUseCase,
    @Inject(GetTenantSimUseCase) private readonly getTenantSimUseCase: GetTenantSimUseCase,
    @Inject(RegisterTenantSimUseCase) private readonly registerTenantSimUseCase: RegisterTenantSimUseCase,
    @Inject(UpdateTenantSimUseCase) private readonly updateTenantSimUseCase: UpdateTenantSimUseCase,
    @Inject(SuspendTenantSimUseCase) private readonly suspendTenantSimUseCase: SuspendTenantSimUseCase,
    @Inject(ReactivateTenantSimUseCase) private readonly reactivateTenantSimUseCase: ReactivateTenantSimUseCase,
    @Inject(UnassignDeviceFromSimUseCase) private readonly unassignDeviceFromSimUseCase: UnassignDeviceFromSimUseCase,
    @Inject(DeleteTenantSimUseCase) private readonly deleteTenantSimUseCase: DeleteTenantSimUseCase,
    @Inject(ExportTenantSimsUseCase) private readonly exportTenantSimsUseCase: ExportTenantSimsUseCase,
    @Inject(GetSimImportTemplateUseCase) private readonly getSimImportTemplateUseCase: GetSimImportTemplateUseCase,
    @Inject(ImportTenantSimsCsvUseCase) private readonly importTenantSimsCsvUseCase: ImportTenantSimsCsvUseCase,
    @Inject(ListTenantSimRequestsUseCase) private readonly listTenantSimRequestsUseCase: ListTenantSimRequestsUseCase,
    @Inject(GetTenantSimRequestUseCase) private readonly getTenantSimRequestUseCase: GetTenantSimRequestUseCase,
    @Inject(SubmitTenantSimRequestUseCase) private readonly submitTenantSimRequestUseCase: SubmitTenantSimRequestUseCase,
    @Inject(GetDeviceMappingTemplateUseCase) private readonly getDeviceMappingTemplateUseCase: GetDeviceMappingTemplateUseCase,
    @Inject(UploadDeviceMappingCsvUseCase) private readonly uploadDeviceMappingCsvUseCase: UploadDeviceMappingCsvUseCase,
    @Inject(ListCarriersUseCase) private readonly listCarriersUseCase: ListCarriersUseCase,
    @Inject(ListBundleCatalogUseCase) private readonly listBundleCatalogUseCase: ListBundleCatalogUseCase,
  ) {
    super(activityLogService);
  }

  @Get()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List tenant SIMs' })
  @ApiOkResponse({ type: TenantSimsListResponse })
  async listTenantSims(@Query() query: ListSimsQueryDto, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return this.withAccessToken(() => this.listTenantSimsUseCase.execute(accessToken, query));
  }

  @Get('export')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export tenant SIMs' })
  @ApiOkResponse({ description: 'CSV/xlsx file', schema: { type: 'string', format: 'binary' } })
  @ApiProduces('text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async exportTenantSims(@Query() query: ListSimsQueryDto, @Headers('authorization') authorization?: string, @Res({ passthrough: true }) res?: Response) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return this.withAccessToken(async () => {
      const result = await this.exportTenantSimsUseCase.execute(accessToken, query);
      (res as any).set({ 'Content-Type': result.contentType, 'Content-Disposition': `attachment; filename="sims-export.${result.ext}"` });
      return new StreamableFile(result.buffer);
    });
  }

  @Get('import/template')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Download SIM import CSV template' })
  @ApiOkResponse({ description: 'CSV template file', schema: { type: 'string', format: 'binary' } })
  @ApiProduces('text/csv')
  getSimImportTemplate(@Res({ passthrough: true }) res?: Response) {
    const { csv, filename } = this.getSimImportTemplateUseCase.execute();
    (res as any).set({ 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${filename}"` });
    return new StreamableFile(Buffer.from(csv));
  }

  @UseGuards(OnboardingSettledGuard)
  @Post('import')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Import SIMs from CSV' })
  @ApiCreatedResponse({ type: ImportTenantSimsResponse })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_CSV_IMPORT_BYTES)))
  async importTenantSimsCsv(@UploadedFile() file: { buffer: Buffer }, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    if (!file?.buffer) throw new BadRequestException('Missing file');
    return rethrowAs(() => this.importTenantSimsCsvUseCase.execute(accessToken, file.buffer), [
      ...accessTokenRules,
      on(CsvParseError, (e) => new BadRequestException(e.message)),
    ]);
  }

  @Get('carriers')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List active carriers for tenants' })
  @ApiOkResponse({ type: CarriersListResponse })
  async listSimCarriers(@Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.listCarriersUseCase.execute(accessToken, true), [invalidTokenRule]);
  }

  @Get('data-bundles')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List bundle plans for tenants' })
  @ApiOkResponse({ type: BundlePlansListResponse })
  async listSimDataBundles(@Query('carrierId') carrierId?: string, @Query('billingCycle') billingCycle?: string, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.listBundleCatalogUseCase.execute(accessToken, { carrierId, billingCycle, activeOnly: true }), [invalidTokenRule]);
  }

  @Get('requests')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List tenant SIM requests' })
  @ApiOkResponse({ type: TenantSimRequestsListResponse })
  async listTenantSimRequests(@Query() query: PageQueryDto, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return this.withAccessToken(() => this.listTenantSimRequestsUseCase.execute(accessToken, query));
  }

  @Get('requests/device-mapping/template')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Download device mapping CSV template' })
  @ApiOkResponse({ description: 'CSV template', schema: { type: 'string', format: 'binary' } })
  @ApiProduces('text/csv')
  getDeviceMappingTemplate(@Res({ passthrough: true }) res?: Response) {
    const { csv, filename } = this.getDeviceMappingTemplateUseCase.execute();
    (res as any).set({ 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${filename}"` });
    return new StreamableFile(Buffer.from(csv));
  }

  @UseGuards(OnboardingSettledGuard)
  @Post('requests/device-mapping')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Upload device mapping CSV' })
  @ApiCreatedResponse({ type: DeviceMappingUploadResponse })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', uploadLimits(MAX_CSV_IMPORT_BYTES)))
  async uploadDeviceMappingCsv(@UploadedFile() file: { buffer: Buffer }, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    if (!file?.buffer) throw new BadRequestException('Missing file');
    return this.withAccessToken(() => this.uploadDeviceMappingCsvUseCase.execute(accessToken, file.buffer));
  }

  @UseGuards(OnboardingSettledGuard)
  @Post('requests')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Submit SIM provisioning request' })
  @ApiCreatedResponse({ type: RequestIdResponse })
  async submitTenantSimRequest(@Body() payload: SubmitSimRequestDto, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.submitTenantSimRequestUseCase.execute(accessToken, payload), tenantSimNotFoundRules);
  }

  @Get('requests/:id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get tenant SIM request detail' })
  @ApiOkResponse({ type: TenantSimRequestDetailResponse })
  async getTenantSimRequest(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.getTenantSimRequestUseCase.execute(accessToken, id), tenantSimNotFoundRules);
  }

  @UseGuards(OnboardingSettledGuard)
  @Post()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Register a SIM' })
  @ApiCreatedResponse({ type: IdResponse })
  async registerTenantSim(@Body() payload: RegisterTenantSimDto, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.registerTenantSimUseCase.execute(accessToken, payload), [
      ...accessTokenRules,
      on(DuplicateSimIccidError, () => new ConflictException('This ICCID cannot be added')),
    ]);
  }

  @Get(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get SIM detail' })
  @ApiOkResponse({ type: TenantSimDetailResponse })
  async getTenantSim(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.getTenantSimUseCase.execute(accessToken, id), tenantSimNotFoundRules);
  }

  @Patch(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update SIM' })
  @ApiOkResponse({ type: TenantSimDetailResponse })
  async updateTenantSim(@Param('id') id: string, @Body() payload: UpdateTenantSimDto, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.updateTenantSimUseCase.execute(accessToken, id, payload), tenantSimNotFoundRules);
  }

  @Post(':id/suspend')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Suspend SIM' })
  @ApiOkResponse({ type: TenantSimActionResponse })
  async suspendTenantSim(@Param('id') id: string, @Body() payload: SuspendSimDto, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.suspendTenantSimUseCase.execute(accessToken, id, payload), tenantSimNotFoundRules);
  }

  @Post(':id/reactivate')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reactivate SIM' })
  @ApiOkResponse({ type: TenantSimActionResponse })
  async reactivateTenantSim(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.reactivateTenantSimUseCase.execute(accessToken, id), tenantSimNotFoundRules);
  }

  @Delete(':id/device')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Unassign device from SIM' })
  @ApiOkResponse({ type: TenantSimActionResponse })
  async unassignDeviceFromSim(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.unassignDeviceFromSimUseCase.execute(accessToken, id), tenantSimNotFoundRules);
  }

  @Delete(':id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete SIM' })
  @ApiOkResponse({ type: TenantSimActionResponse })
  async deleteTenantSim(@Param('id') id: string, @Headers('authorization') authorization?: string) {
    const accessToken = this.extractBearerToken(authorization);
    if (!accessToken) throw new UnauthorizedException('Missing authorization');
    return rethrowAs(() => this.deleteTenantSimUseCase.execute(accessToken, id), tenantSimNotFoundRules);
  }

  // ─── System: Carriers & Bundle Catalog ────────────────────────────────────
}
