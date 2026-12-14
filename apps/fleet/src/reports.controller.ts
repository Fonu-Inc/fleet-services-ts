import {
  Res,
  Param,
  Inject,
  Get,
  BadRequestException,
  Req,
  Controller,
  UseGuards,
  Header,
  Query,
} from "@nestjs/common";
import { ApiOperation, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Roles, Role, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext, type DownloadResponse } from "./base.controller";
import {
  DeliveryMetricsUseCase,
  ExportUseCase,
  DashboardUseCase,
  ExportEntity,
  ReportsSummaryUseCase,
  ActivityTrendUseCase,
  VehicleActivityUseCase,
} from "./contexts/fleet/reports";
import { DeliveryMetricsResponse, DashboardResponse } from "./dto/fleet.schema";
import {
  ActivityTrendQueryDto,
  ActivityTrendResponse,
  ReportsSummaryQueryDto,
  ReportsSummaryResponse,
  VehicleActivityQueryDto,
  VehicleActivityResponse,
} from "./dto/report.dto";
import { TenantScoped } from "./tenant-scoped.decorator";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { DRIVER_REPOSITORY, type DriverRepository } from "./contexts/fleet/drivers/domain/repositories/driver.repository";
import { ownedDriverIdsFrom } from "./contexts/fleet/drivers/domain/driver-roster";
import type { OwnerScope } from "./contexts/fleet/reports/domain/owner-scope";
import { Portals, OnResource } from "@shared/access";

@ApiTags("Reports")
@Portals("tenant")
@OnResource("tenant.reports")
@Controller("reports")
@TenantScoped()
@UseGuards(RolesGuard)
export class ReportsController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(DashboardUseCase) private readonly dashboardUseCase: DashboardUseCase,
    @Inject(DeliveryMetricsUseCase) private readonly deliveryMetricsUseCase: DeliveryMetricsUseCase,
    @Inject(ExportUseCase) private readonly exportUseCase: ExportUseCase,
    @Inject(ReportsSummaryUseCase) private readonly summaryUseCase: ReportsSummaryUseCase,
    @Inject(ActivityTrendUseCase) private readonly trendUseCase: ActivityTrendUseCase,
    @Inject(VehicleActivityUseCase) private readonly vehicleActivityUseCase: VehicleActivityUseCase,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(DRIVER_REPOSITORY) private readonly drivers: DriverRepository,
  ) {
    super(auditLog, bus);
  }

  @Get("dashboard")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Operational dashboard — I01" })
  @ApiOkResponse({ type: DashboardResponse })
  async getDashboard(@Req() req: FleetRequestContext): Promise<DashboardResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.dashboardUseCase.execute(tenantId, await this.ownerScope(tenantId, req));
    return { status: true, message: "success", data } as unknown as DashboardResponse;
  }

  @Get("delivery-metrics")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Delivery metrics — I05" })
  @ApiOkResponse({ type: DeliveryMetricsResponse })
  async getDeliveryMetrics(@Req() req: FleetRequestContext): Promise<DeliveryMetricsResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.deliveryMetricsUseCase.execute(tenantId, await this.ownerScope(tenantId, req));
    return { status: true, message: "success", data } as unknown as DeliveryMetricsResponse;
  }

  @Get("summary")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Daily or weekly summary for the Reports page (Lagos time)" })
  @ApiOkResponse({ type: ReportsSummaryResponse })
  async getSummary(@Query() query: ReportsSummaryQueryDto, @Req() req: FleetRequestContext): Promise<ReportsSummaryResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.summaryUseCase.execute(tenantId, query.period ?? "daily", await this.ownerScope(tenantId, req));
    return { status: true, message: "success", data } as unknown as ReportsSummaryResponse;
  }

  @Get("activity-trend")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Jobs created vs completed per bucket of the range (Lagos time)" })
  @ApiOkResponse({ type: ActivityTrendResponse })
  async getActivityTrend(@Query() query: ActivityTrendQueryDto, @Req() req: FleetRequestContext): Promise<ActivityTrendResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.trendUseCase.execute(tenantId, query.range ?? "today", await this.ownerScope(tenantId, req));
    return { status: true, message: "success", data } as unknown as ActivityTrendResponse;
  }

  @Get("vehicle-activity")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Dispatch jobs as vehicle trips, searchable and paged" })
  @ApiOkResponse({ type: VehicleActivityResponse })
  async getVehicleActivity(@Query() query: VehicleActivityQueryDto, @Req() req: FleetRequestContext): Promise<VehicleActivityResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.vehicleActivityUseCase.execute(tenantId, {
      search: query.search,
      status: query.status,
      page: Number(query.page ?? 1),
      limit: Number(query.limit ?? 50),
    }, await this.ownerScope(tenantId, req));
    return { status: true, message: "success", data } as unknown as VehicleActivityResponse;
  }

  @Get("export/:entity")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @Header("Content-Type", "text/csv")
  @ApiOperation({ summary: "CSV export — I07" })
  @ApiOkResponse({ description: "CSV file", schema: { type: "string", format: "binary" } })
  async exportCsv(
    @Param("entity") entity: string,
    @Req() req: FleetRequestContext,
    @Res() res: DownloadResponse,
  ): Promise<void> {
    const validEntities: ExportEntity[] = ["jobs", "vehicles", "drivers", "alerts", "fuel"];
    if (!validEntities.includes(entity as ExportEntity)) {
      throw new BadRequestException(`entity must be one of: ${validEntities.join(", ")}`);
    }
    const tenantId = this.tenantIdFromRequest(req);
    const csv = await this.exportUseCase.toCsv(entity as ExportEntity, tenantId, await this.ownerScope(tenantId, req));
    res.setHeader("Content-Disposition", `attachment; filename="${entity}.csv"`);
    res.send(csv);
  }

  /** An owner operator in someone else's tenant reports on their own vehicles and drivers only. */
  private async ownerScope(tenantId: string, req: FleetRequestContext): Promise<OwnerScope> {
    const vehicleIds = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    if (!vehicleIds) return null;
    return { vehicleIds, driverIds: ownedDriverIdsFrom(vehicleIds, await this.drivers.findAll({ tenantId })) };
  }
}
