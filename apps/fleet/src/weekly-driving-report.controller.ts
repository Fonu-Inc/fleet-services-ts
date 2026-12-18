import { BadRequestException, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Query, Req, UnauthorizedException, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { OnResource, Portals } from "@shared/access";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Role, Roles, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, type FleetRequestContext } from "./base.controller";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { TenantScoped } from "./tenant-scoped.decorator";
import { DrivingReportScheduleService } from "./driving-report-schedule.service";
import { weeklyDrivingView, type ReportPeriod } from "./weekly-driving-report.domain";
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
    @Inject(DrivingReportScheduleService) private readonly schedule: DrivingReportScheduleService,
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
    await this.report.send(to, figures, undefined, req.user?.role);
    return { status: true, message: "success", data: { to, figures } };
  }

  @Get("current")
  @Roles(Role.OWNER_OPERATOR, Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Driving report figures for today, this week (Monday on) or this month (the 1st on), Lagos time, against the period before" })
  @ApiQuery({ name: "period", required: false, enum: ["day", "week", "month"] })
  async current(@Query("period") period: string | undefined, @Req() req: FleetRequestContext) {
    const chosen = (["day", "week", "month"] as const).find((p) => p === (period ?? "week"));
    if (!chosen) throw new BadRequestException("period must be one of: day, week, month");
    const tenantId = this.tenantIdFromRequest(req);
    const figures = await this.report.figures(tenantId, await this.ownedVehicleIdsFor(this.vehicles, tenantId, req), new Date(), chosen as ReportPeriod);
    return { status: true, message: "success", data: { figures, view: weeklyDrivingView(figures) } };
  }

  @Get("notifications")
  @Roles(Role.OWNER_OPERATOR, Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "The signed-in user's in-app driving insights reports, newest first, with the unread count" })
  @ApiQuery({ name: "limit", required: false, type: Number })
  async notifications(@Query("limit") limit: string | undefined, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.schedule.inbox(tenantId, this.userIdOf(req), Math.min(Math.max(parseInt(limit ?? "20", 10) || 20, 1), 50), req.user?.role);
    return { status: true, message: "success", data };
  }

  @Post("notifications/:id/read")
  @HttpCode(200)
  @Roles(Role.OWNER_OPERATOR, Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Marks one of the signed-in user's driving insights reports read" })
  async markRead(@Param("id") id: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    if (!(await this.schedule.markRead(tenantId, this.userIdOf(req), id))) throw new NotFoundException("Driving report not found");
    return { status: true, message: "success", data: { id } };
  }

  private userIdOf(req: FleetRequestContext): string {
    const userId = req.user?.userId;
    if (!userId) throw new UnauthorizedException("No signed-in user");
    return userId;
  }
}
