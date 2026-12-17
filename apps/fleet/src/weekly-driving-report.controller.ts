import { BadRequestException, Controller, Get, HttpCode, Inject, Post, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { OnResource, Portals } from "@shared/access";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Role, Roles, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, type FleetRequestContext } from "./base.controller";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { TenantScoped } from "./tenant-scoped.decorator";
import { weeklyDrivingView } from "./weekly-driving-report.domain";
import { WeeklyDrivingReportService } from "./weekly-driving-report.service";

@ApiTags("Weekly driving report")
@Portals("tenant")
@OnResource("tenant.alerts")
@Controller("driving-report")
@TenantScoped()
@UseGuards(RolesGuard)
export class WeeklyDrivingReportController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(WeeklyDrivingReportService) private readonly report: WeeklyDrivingReportService,
  ) {
    super(auditLog, bus);
  }

  @Get("weekly")
  @Roles(Role.OWNER_OPERATOR, Role.ENTERPRISE_ADMIN)
  @ApiOperation({ summary: "This week's driving report figures, Monday to today on Lagos time, against the same days last week" })
  async weekly(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const figures = await this.report.figures(tenantId, await this.ownedVehicleIdsFor(this.vehicles, tenantId, req));
    return { status: true, message: "success", data: { figures, view: weeklyDrivingView(figures) } };
  }

  @Post("weekly/send-to-me")
  @HttpCode(200)
  @Roles(Role.OWNER_OPERATOR, Role.ENTERPRISE_ADMIN)
  @ApiOperation({ summary: "Emails this week's driving report to the signed-in user's own address" })
  async sendToMe(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const to = req.user?.email?.trim();
    if (!to) throw new BadRequestException("Your account has no email address");
    const figures = await this.report.figures(tenantId, await this.ownedVehicleIdsFor(this.vehicles, tenantId, req));
    await this.report.send(to, figures);
    return { status: true, message: "success", data: { to, figures } };
  }
}
