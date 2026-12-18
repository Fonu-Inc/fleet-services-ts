import {
  BadRequestException,
  Param,
  Inject,
  Get,
  Req,
  NotFoundException,
  Controller,
  UseGuards,
  Post,
  Query,
  Body,
} from "@nestjs/common";
import {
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
  ListAlertsUseCase,
  AcknowledgeAlertUseCase,
  ResolveAlertUseCase,
  AlertNotFoundError,
  GetAlertStatsUseCase,
  AlertInboxUseCase,
} from "./contexts/fleet/alerts";
import { ALERT_STATUSES, Alert as FleetAlert, AlertStatus } from "./contexts/fleet/alerts/domain/alert.entity";
import { AlertStatsResponse, AlertResponse, AlertListResponse } from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource, Requires } from "@shared/access";
import { alertPosition } from "./contexts/fleet/tracking/domain/alert-position";
import { AlertDetailService } from "./alert-detail.service";
import { AlertInboxActionDto } from "./dto/alert-inbox.dto";
import { ALERT_REPOSITORY, type AlertRepository } from "./contexts/fleet/alerts/domain/alert.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { on, rethrowAs } from "@shared/errors";

const alertRules = [on(AlertNotFoundError, (error) => new NotFoundException(error.message))];

const MAX_ALERTS = 200;
const INBOX_PAGE = 20;

function alertTimeParam(name: string, value?: string): Date | undefined {
  if (!value) return undefined;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw new BadRequestException(`${name} must be an ISO time`);
  return at;
}

@ApiTags("Alerts")
@Portals("tenant")
@OnResource("tenant.alerts")
@Controller("alerts")
@TenantScoped()
@UseGuards(RolesGuard)
export class AlertsController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(ListAlertsUseCase) private readonly listAlertsUseCase: ListAlertsUseCase,
    @Inject(AcknowledgeAlertUseCase) private readonly acknowledgeAlertUseCase: AcknowledgeAlertUseCase,
    @Inject(ResolveAlertUseCase) private readonly resolveAlertUseCase: ResolveAlertUseCase,
    @Inject(GetAlertStatsUseCase) private readonly getAlertStatsUseCase: GetAlertStatsUseCase,
    @Inject(ALERT_REPOSITORY) private readonly alerts: AlertRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(AlertInboxUseCase) private readonly inbox: AlertInboxUseCase,
    @Inject(AlertDetailService) private readonly detail: AlertDetailService,
  ) {
    super(auditLog, bus);
  }

  @Get("stats")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Alert statistics — H06" })
  @ApiOkResponse({ type: AlertStatsResponse })
  async getAlertStats(@Req() req: FleetRequestContext): Promise<AlertStatsResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    const data = await this.getAlertStatsUseCase.execute(tenantId, owned ? [...owned] : undefined);
    return { status: true, message: "success", data } as unknown as AlertStatsResponse;
  }

  @Get()
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({ summary: "List alerts — H04" })
  @ApiQuery({ name: "status", required: false, enum: ALERT_STATUSES })
  @ApiQuery({ name: "type", required: false, type: String })
  @ApiQuery({ name: "vehicleId", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number, description: "Newest first; default and maximum 200" })
  @ApiQuery({ name: "from", required: false, type: String, description: "Triggered at or after this ISO time" })
  @ApiQuery({ name: "to", required: false, type: String, description: "Triggered before this ISO time" })
  @ApiOkResponse({ type: AlertListResponse })
  async listAlerts(
    @Req() req: FleetRequestContext,
    @Query("status") status?: string,
    @Query("type") type?: string,
    @Query("vehicleId") vehicleId?: string,
    @Query("limit") limit?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ): Promise<AlertListResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    const alerts = await this.listAlertsUseCase.execute(tenantId, {
      status: status as AlertStatus | undefined,
      type,
      vehicleId: owned ? undefined : vehicleId,
      vehicleIdIn: owned ? (vehicleId ? [...owned].filter((id) => id === vehicleId) : [...owned]) : undefined,
      from: alertTimeParam("from", from),
      to: alertTimeParam("to", to),
      limit: Math.min(Math.max(Math.floor(Number(limit)) || MAX_ALERTS, 1), MAX_ALERTS),
    });
    const data = alerts.map((alert) => this.serializeAlert(alert));
    return { status: true, message: "success", data } as unknown as AlertListResponse;
  }

  @Get("inbox")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Notification bell",
    description: "Unresolved alerts from the last 30 days that the caller has not cleared, newest first, with the caller's own read state.",
  })
  @ApiQuery({ name: "limit", required: false, type: Number, description: "Default 20, maximum 200" })
  async listInbox(@Req() req: FleetRequestContext, @Query("limit") limit?: string) {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    const page = Math.min(Math.max(Math.floor(Number(limit)) || INBOX_PAGE, 1), MAX_ALERTS);
    const { total, unread, items } = await this.inbox.list(tenantId, this.userIdOf(req), owned, page);
    const data = {
      total,
      unread,
      items: items.map(({ alert, read }) => ({
        id: alert.id,
        type: alert.type,
        severity: alert.severity,
        status: alert.status,
        vehicleId: alert.vehicleId,
        details: alert.details,
        ...alertPosition(alert.details),
        triggeredAt: alert.triggeredAt.toISOString(),
        read,
      })),
    };
    return { status: true, message: "success", data };
  }

  @Post("inbox/read")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @Requires("tenant.alerts.read")
  @ApiOperation({ summary: "Mark bell alerts seen", description: "Per person. Without alertIds, every alert in the caller's bell." })
  async markInboxRead(@Body() body: AlertInboxActionDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    const data = await this.inbox.markRead(tenantId, this.userIdOf(req), owned, body.alertIds);
    return { status: true, message: "success", data };
  }

  @Post("inbox/clear")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @Requires("tenant.alerts.read")
  @ApiOperation({
    summary: "Clear bell alerts",
    description: "Removes alerts from the caller's bell only; the alert itself and colleagues' bells are untouched. Without alertIds, clears every alert in the bell.",
  })
  async clearInbox(@Body() body: AlertInboxActionDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    const data = await this.inbox.clear(tenantId, this.userIdOf(req), owned, body.alertIds);
    return { status: true, message: "success", data };
  }

  @Get(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Alert details",
    description: "What happened, when, where and why: the vehicle, driver, zone or violation rule behind the alert, its position and a one-line reason.",
  })
  async getAlert(@Param("id") id: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertAlertInScope(tenantId, id, req);
    const alert = await this.alerts.findById(tenantId, id);
    if (!alert) throw new NotFoundException("Alert not found");
    const [context, read] = await Promise.all([
      this.detail.describe(alert),
      this.inbox.isRead(tenantId, this.userIdOf(req), id),
    ]);
    return { status: true, message: "success", data: { ...this.serializeAlert(alert), ...context, read } };
  }

  @Post(":id/acknowledge")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER)
  @ApiOperation({ summary: "Acknowledge alert — H04" })
  @ApiOkResponse({ type: AlertResponse })
  async acknowledgeAlert(
    @Param("id") id: string,
    @Req() req: FleetRequestContext,
  ): Promise<AlertResponse> {
    return rethrowAs(async () => {
      const tenantId = this.tenantIdFromRequest(req);
      await this.assertAlertInScope(tenantId, id, req);
      const alert = await this.acknowledgeAlertUseCase.execute(
        tenantId,
        id,
        req.user?.userId ?? "system",
      );
      await this.recordActivity(req, {
        entityType: "alert",
        entityId: id,
        action: "alert.acknowledged",
        summary: "Alert acknowledged",
        metadata: {
          status: alert.status,
          type: alert.type,
          vehicleId: alert.vehicleId,
        },
      });
      return { status: true, message: "success", data: this.serializeAlert(alert) } as unknown as AlertResponse;
    }, alertRules);
  }

  @Post(":id/resolve")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER)
  @ApiOperation({ summary: "Resolve alert — H04" })
  @ApiOkResponse({ type: AlertResponse })
  async resolveAlert(
    @Param("id") id: string,
    @Req() req: FleetRequestContext,
  ): Promise<AlertResponse> {
    return rethrowAs(async () => {
      const tenantId = this.tenantIdFromRequest(req);
      await this.assertAlertInScope(tenantId, id, req);
      const alert = await this.resolveAlertUseCase.execute(
        tenantId,
        id,
        req.user?.userId ?? "system",
      );
      await this.recordActivity(req, {
        entityType: "alert",
        entityId: id,
        action: "alert.resolved",
        summary: "Alert resolved",
        metadata: {
          status: alert.status,
          type: alert.type,
          vehicleId: alert.vehicleId,
        },
      });
      return { status: true, message: "success", data: this.serializeAlert(alert) } as unknown as AlertResponse;
    }, alertRules);
  }

  private serializeAlert(alert: FleetAlert) {
    return {
      ...alert.toPrimitives(),
      createdAt: alert.triggeredAt.toISOString(),
      triggeredAt: alert.triggeredAt.toISOString(),
      acknowledgedAt: alert.acknowledgedAt?.toISOString() ?? null,
      resolvedAt: alert.resolvedAt?.toISOString() ?? null,
      escalatedAt: alert.escalatedAt?.toISOString() ?? null,
    };
  }

  private userIdOf(req: FleetRequestContext): string {
    return req.user?.userId ?? "system";
  }

  /** An owner operator acts only on alerts raised on their own vehicles; any other reads as not found. */
  private async assertAlertInScope(tenantId: string, id: string, req: FleetRequestContext): Promise<void> {
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    if (!owned) return;
    const alert = await this.alerts.findById(tenantId, id);
    if (!alert?.vehicleId || !owned.has(alert.vehicleId)) throw new NotFoundException("Alert not found");
  }
}
