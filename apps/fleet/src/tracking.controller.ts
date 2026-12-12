import { BadRequestException, Controller, Get, Inject, NotFoundException, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Role, Roles, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext } from "./base.controller";
import { LiveTrackingUseCase } from "./contexts/fleet/tracking/application/live-tracking.use-case";
import { alertPosition } from "./contexts/fleet/tracking/domain/alert-position";
import {
  ShareLinkExpiredError,
  ShareVehicleLocationUseCase,
  ViewSharedLocationUseCase,
} from "./contexts/fleet/tracking/application/share-location.use-cases";
import { ALERT_REPOSITORY, type AlertRepository } from "./contexts/fleet/alerts/domain/alert.repository";
import type { AlertStatus } from "./contexts/fleet/alerts/domain/alert.entity";

const ALERT_STATUSES = ["open", "acknowledged", "resolved", "escalated"] as const satisfies readonly AlertStatus[];
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource } from "@shared/access";

@ApiTags("Live Tracking")
@Portals("tenant")
@OnResource("tenant.tracking")
@Controller("tracking")
@TenantScoped()
@UseGuards(RolesGuard)
export class TrackingController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(LiveTrackingUseCase) private readonly liveTrackingUseCase: LiveTrackingUseCase,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(ShareVehicleLocationUseCase) private readonly shareLocationUseCase: ShareVehicleLocationUseCase,
    @Inject(ALERT_REPOSITORY) private readonly alerts: AlertRepository,
  ) {
    super(auditLog, bus);
  }

  @Get("live")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Live tracking snapshot",
    description:
      "Every vehicle's latest position, status, driver and active job, with the status-bar counts. Drawn once on load; the socket carries changes after that.",
  })
  @ApiOkResponse({ description: "Fleet snapshot for the Live Tracking map" })
  async live(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.liveTrackingUseCase.execute({
      tenantId,
      ownedVehicleIds: await this.ownedVehicleIdsFor(this.vehicles, tenantId, req),
    });
    return { status: true, message: "success", data };
  }

  @Get("vehicles")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Vehicle list panel",
    description: "The same rows as the snapshot, filtered by the search box.",
  })
  @ApiQuery({ name: "query", required: false, type: String })
  @ApiOkResponse({ description: "Vehicles matching the search" })
  async vehicleList(@Query("query") query: string | undefined, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.liveTrackingUseCase.execute({
      tenantId,
      ownedVehicleIds: await this.ownedVehicleIdsFor(this.vehicles, tenantId, req),
      query,
    });
    return { status: true, message: "success", data };
  }

  @Get("alerts")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Map alerts panel",
    description: "Recent alerts for the fleet, newest first. latitude/longitude are where the alert fired, null when unknown.",
  })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiQuery({ name: "status", required: false, type: String, description: "Comma list of open, acknowledged, resolved, escalated; default all" })
  @ApiOkResponse({ description: "Recent alerts; total counts every matching alert, not just this page" })
  async alertFeed(@Query("limit") limit: string | undefined, @Query("status") status: string | undefined, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    const statuses = this.alertStatuses(status);

    // Alerts are keyed on the vehicle, so an owner operator sees only alerts
    // raised on vehicles they hold.
    const vehicleIdIn = owned === null ? undefined : [...owned];
    const [recent, counts] = await Promise.all([
      this.alerts.findAll(tenantId, { vehicleIdIn, statusIn: statuses, limit: this.alertLimit(limit) }),
      this.alerts.countBy(tenantId, vehicleIdIn),
    ]);
    const total = counts.filter((c) => !statuses || statuses.includes(c.status)).reduce((n, c) => n + c.count, 0);
    const items = recent.map((alert) => ({
      id: alert.id,
      type: alert.type,
      severity: alert.severity,
      status: alert.status,
      vehicleId: alert.vehicleId,
      details: alert.details,
      ...alertPosition(alert.details),
      triggeredAt: alert.triggeredAt.toISOString(),
    }));

    return { status: true, message: "success", data: { total, items } };
  }

  @Post("vehicles/:id/share")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Share a vehicle's location",
    description:
      "Mints a private link that follows the vehicle's current job and expires with it. The URL is returned once and cannot be shown again.",
  })
  @ApiOkResponse({ description: "The share link" })
  async shareLocation(@Param("id") vehicleId: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    // Out of scope reads as missing, so an id is not worth guessing.
    if (owned !== null && !owned.has(vehicleId)) throw new NotFoundException("Vehicle not found");

    const data = await this.shareLocationUseCase.execute({
      tenantId,
      vehicleId,
      createdBy: req.user?.userId ?? "unknown",
    });

    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: vehicleId,
      action: "vehicle.location.shared",
      summary: "Vehicle location shared",
      metadata: { expiresAt: data.expiresAt, reusedExistingLink: data.alreadyShared },
    });

    return { status: true, message: "success", data };
  }

  private alertStatuses(raw: string | undefined): AlertStatus[] | undefined {
    if (raw === undefined || raw.trim() === "") return undefined;
    const statuses = raw.split(",").map((s) => s.trim());
    const bad = statuses.find((s) => !(ALERT_STATUSES as readonly string[]).includes(s));
    if (bad !== undefined) throw new BadRequestException({ message: `status must be among ${ALERT_STATUSES.join(", ")}`, field: "status" });
    return statuses as AlertStatus[];
  }

  private alertLimit(raw: string | undefined): number {
    const parsed = Number(raw ?? 50);
    if (!Number.isFinite(parsed) || parsed <= 0) return 50;
    return Math.min(Math.floor(parsed), 200);
  }
}
