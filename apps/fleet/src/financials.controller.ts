import {
  BadRequestException,
  Body,
  Res,
  Param,
  Inject,
  Get,
  Req,
  Controller,
  UseGuards,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import {
  ApiNotFoundResponse,
  ApiOperation,
  ApiQuery,
  ApiOkResponse,
  ApiTags,
} from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Roles, Role, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext } from "./base.controller";
import {
  StatementExportQueryDto,
  ComputeProfitabilityDto,
  StatementQueryDto,
  UpsertFinancialConfigDto,
  FinancialSummaryQueryDto,
  normalizeFinancialConfig,
  normalizeStatementOptions,
} from "./dto/financials.dto";
import {
  FinancialSummaryResponse,
  FinancialConfigListResponse,
  FinancialConfigResponse,
  VehicleProfitabilityListResponse,
  FinancialStatementResponse,
  FinancialConfigNullableResponse,
} from "./dto/fleet.schema";
import { ListVehiclesUseCase } from "./contexts/fleet/vehicles";
import { FleetFinancialsUseCase } from "./fleet-financials.use-case";
import { parseAnalyticsRange } from "./contexts/fleet/reports/domain/analytics-range";
import { AnalyticsRangeQueryDto, ProfitLossResponse } from "./dto/analytics-reports.dto";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource, Requires } from "@shared/access";

@ApiTags("Financials")
@Portals("tenant")
@OnResource("tenant.financials")
@Controller("financials")
@TenantScoped()
@UseGuards(RolesGuard)
export class FinancialsController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(FleetFinancialsUseCase) private readonly fleetFinancialsUseCase: FleetFinancialsUseCase,
    @Inject(ListVehiclesUseCase) private readonly listVehiclesUseCase: ListVehiclesUseCase,
  ) {
    super(auditLog, bus);
  }

  /** An owner operator's figures cover their own vehicles; null for every other role. */
  private ownedVehicleIds(tenantId: string, req: FleetRequestContext) {
    return this.ownedVehicleIdsVia(this.listVehiclesUseCase, tenantId, req);
  }

  // Computes a figure from existing records; changes nothing.
  @Requires("tenant.financials.read")
  @Post("profitability")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({ summary: "Compute per-vehicle profitability" })
  @ApiOkResponse({ description: "Profitability array", type: VehicleProfitabilityListResponse })
  async computeProfitability(@Body() body: ComputeProfitabilityDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const filters = {
      from: body.from,
      to: body.to,
      search: body.search,
      marginFrom: body.marginFrom,
      marginTo: body.marginTo,
      revenueFrom: body.revenueFrom,
      revenueTo: body.revenueTo,
      netProfitFrom: body.netProfitFrom,
      netProfitTo: body.netProfitTo,
      scoreFrom: body.scoreFrom,
      scoreTo: body.scoreTo,
    };
    const data = await this.fleetFinancialsUseCase.computeProfitability(
      tenantId,
      body.periodMonths ?? 1,
      filters,
      await this.ownedVehicleIds(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Get("summary")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({ summary: "Fleet financial summary" })
  @ApiQuery({ name: "from", required: false, type: String })
  @ApiQuery({ name: "to", required: false, type: String })
  @ApiOkResponse({ description: "Financial summary", type: FinancialSummaryResponse })
  async getFinancialSummary(@Query() query: FinancialSummaryQueryDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.fleetFinancialsUseCase.summary(
      tenantId,
      { from: query.from, to: query.to },
      await this.ownedVehicleIds(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Get("profit-loss")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({
    summary: "Profit and loss for a window with a six-month trend",
    description:
      "Revenue is the amount of delivered jobs. Costs are recorded fuel, completed maintenance and the fixed costs set per vehicle, counted for the share of each month the window covers.",
  })
  @ApiQuery({ name: "from", required: false, type: String })
  @ApiQuery({ name: "to", required: false, type: String })
  @ApiOkResponse({ description: "Profit and loss figures and monthly trend", type: ProfitLossResponse })
  async getProfitLoss(@Query() query: AnalyticsRangeQueryDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.fleetFinancialsUseCase.profitLoss(
      tenantId,
      parseAnalyticsRange(query.from, query.to),
      await this.ownedVehicleIds(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Get("configs")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({ summary: "List financial configs" })
  @ApiOkResponse({ description: "Financial configs array", type: FinancialConfigListResponse })
  async listFinancialConfigs(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.fleetFinancialsUseCase.listConfigs(tenantId, await this.ownedVehicleIds(tenantId, req));
    return { status: true, message: "success", data };
  }

  @Get("configs/:vehicleId")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({ summary: "Get financial config for a vehicle" })
  @ApiOkResponse({ description: "Financial config", type: FinancialConfigNullableResponse })
  @ApiNotFoundResponse({ description: "Vehicle not found" })
  async getFinancialConfig(@Param("vehicleId") vehicleId: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertOwnsVehicle(this.listVehiclesUseCase, tenantId, vehicleId, req);
    const data = await this.runFleetUseCase(() => this.fleetFinancialsUseCase.getConfig(tenantId, vehicleId));
    return { status: true, message: "success", data };
  }

  @Put("configs/:vehicleId")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @ApiOperation({ summary: "Upsert financial config for a vehicle" })
  @ApiOkResponse({ description: "Config upserted", type: FinancialConfigResponse })
  @ApiNotFoundResponse({ description: "Vehicle not found" })
  async upsertFinancialConfig(@Param("vehicleId") vehicleId: string, @Body() body: UpsertFinancialConfigDto, @Req() req: FleetRequestContext) {
    const fields = normalizeFinancialConfig(body);
    // An empty body would otherwise write a row of nulls that the UI then
    // reads back as a configured vehicle.
    if (Object.keys(fields).length === 0) {
      throw new BadRequestException("No cost fields supplied");
    }
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertOwnsVehicle(this.listVehiclesUseCase, tenantId, vehicleId, req);
    const data = await this.runFleetUseCase(() => this.fleetFinancialsUseCase.upsertConfig(tenantId, vehicleId, fields));
    return { status: true, message: "success", data };
  }

  @Get("vehicle-pl/export")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({ summary: "Export vehicle P&L as CSV" })
  @ApiOkResponse({ description: "CSV file", content: { "text/csv": {} } })
  async exportVehiclePL(@Req() req: FleetRequestContext, @Res({ passthrough: false }) res: any) {
    const tenantId = this.tenantIdFromRequest(req);
    const csv = await this.fleetFinancialsUseCase.exportVehiclePL(tenantId, await this.ownedVehicleIds(tenantId, req));
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=vehicle-pl.csv");
    res.send(csv);
  }

  @Get("cost-breakdown/export")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({ summary: "Export cost breakdown as CSV" })
  @ApiOkResponse({ description: "CSV file", content: { "text/csv": {} } })
  async exportCostBreakdown(@Req() req: FleetRequestContext, @Res({ passthrough: false }) res: any) {
    const tenantId = this.tenantIdFromRequest(req);
    const csv = await this.fleetFinancialsUseCase.exportCostBreakdown(tenantId, await this.ownedVehicleIds(tenantId, req));
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", "attachment; filename=cost-breakdown.csv");
    res.send(csv);
  }

  @Get("statement/export")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({ summary: "Export the financial statement as PDF, CSV, or Excel" })
  @ApiQuery({ name: "format", required: false, enum: ["pdf", "csv", "xlsx"] })
  @ApiQuery({ name: "periodMonths", required: false, type: Number })
  @ApiOkResponse({ description: "Statement file", content: { "application/pdf": {}, "text/csv": {}, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {} } })
  async exportFinancialStatement(@Query() query: StatementExportQueryDto, @Req() req: FleetRequestContext, @Res({ passthrough: false }) res: any) {
    const tenantId = this.tenantIdFromRequest(req);
    const { body, contentType, filename } = await this.fleetFinancialsUseCase.exportStatement(
      tenantId,
      query.format ?? "pdf",
      query.periodMonths ?? 1,
      normalizeStatementOptions(query),
      await this.ownedVehicleIds(tenantId, req),
    );
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `attachment; filename=${filename}`);
    res.send(body);
  }

  @Get("statement")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.FINANCE_VIEWER)
  @ApiOperation({ summary: "Financial statement with score + 5-category cost breakdown" })
  @ApiQuery({ name: "periodMonths", required: false, type: Number })
  @ApiOkResponse({ type: FinancialStatementResponse })
  async getFinancialStatement(@Query() query: StatementQueryDto, @Req() req: FleetRequestContext): Promise<FinancialStatementResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.fleetFinancialsUseCase.buildStatement(
      tenantId,
      query.periodMonths ?? 1,
      await this.ownedVehicleIds(tenantId, req),
    );
    return { status: true, message: "success", data } as unknown as FinancialStatementResponse;
  }

  /* ── Fuel Management Aliases (Phase 7) ─────────────────────────────────── */
}
