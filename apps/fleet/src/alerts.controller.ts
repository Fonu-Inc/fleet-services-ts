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
} from "./contexts/fleet/alerts";
import { ALERT_STATUSES, Alert as FleetAlert, AlertStatus } from "./contexts/fleet/alerts/domain/alert.entity";
import { AlertStatsResponse, AlertResponse, AlertListResponse } from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource } from "@shared/access";
import { ALERT_REPOSITORY, type AlertRepository } from "./contexts/fleet/alerts/domain/alert.repository";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { on, rethrowAs } from "@shared/errors";

const alertRules = [on(AlertNotFoundError, (error) => new NotFoundException(error.message))];

const MAX_ALERTS = 200;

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

  /** Health check */

  /** An owner operator acts only on alerts raised on their own vehicles; any other reads as not found. */
  private async assertAlertInScope(tenantId: string, id: string, req: FleetRequestContext): Promise<void> {
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    if (!owned) return;
    const alert = await this.alerts.findById(tenantId, id);
    if (!alert?.vehicleId || !owned.has(alert.vehicleId)) throw new NotFoundException("Alert not found");
  }
}
