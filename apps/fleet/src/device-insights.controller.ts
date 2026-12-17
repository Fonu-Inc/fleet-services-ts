import { BadRequestException, Controller, Get, Inject, NotFoundException, Param, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from "@nestjs/swagger";
import { Portals, OnResource } from "@shared/access";
import { AppConfigService } from "@shared/config";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Role, Roles, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, type FleetRequestContext } from "./base.controller";
import { getFleetOrm } from "./contexts/fleet/shared/infrastructure/persistence/fleet-orm";
import { VEHICLE_REPOSITORY, type VehicleRepository } from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { scopeDigest, type DeviceInsightsDigest } from "./device-insights.domain";
import { TenantScoped } from "./tenant-scoped.decorator";

const DEFAULT_DAYS = 7;
const MAX_DAYS = 30;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

type Row = { id: string; day: string | Date; time_zone: string; summary: DeviceInsightsDigest | string; created_at: Date };

@ApiTags("Device insights")
@Portals("tenant")
@OnResource("tenant.alerts")
@Controller("device-insights")
@TenantScoped()
@UseGuards(RolesGuard)
export class DeviceInsightsController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(AppConfigService) private readonly config: AppConfigService,
  ) {
    super(auditLog, bus);
  }

  @Get("digests")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({ summary: "End-of-day device insights, newest first" })
  @ApiQuery({ name: "days", required: false, description: `How many days back, at most ${MAX_DAYS}` })
  async digests(@Req() req: FleetRequestContext, @Query("days") days?: string) {
    const tenantId = this.tenantIdFromRequest(req);
    if (this.config.persistence.backend !== "mikro-orm") return { status: true, message: "success", data: [] };
    const limit = Math.min(MAX_DAYS, Math.max(1, Number(days) || DEFAULT_DAYS));
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    const rows = await (await getFleetOrm(this.config.db)).em.fork().getConnection().execute<Row[]>(
      `select id, day::text as day, time_zone, summary, created_at from fleet_device_insight_digests
       where tenant_id = ? order by day desc limit ?`,
      [tenantId, limit],
    );
    return { status: true, message: "success", data: rows.map((row) => toView(row, owned)) };
  }

  @Get("digests/:day")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({ summary: "One day's device insights in full: every vehicle and tracker, its activity, violations, alarms and issues" })
  @ApiParam({ name: "day", description: "Local day, YYYY-MM-DD" })
  async digest(@Req() req: FleetRequestContext, @Param("day") day: string) {
    const tenantId = this.tenantIdFromRequest(req);
    if (!DAY.test(day) || Number.isNaN(Date.parse(day))) throw new BadRequestException("day must be YYYY-MM-DD");
    if (this.config.persistence.backend !== "mikro-orm") throw new NotFoundException("No device insights for that day");
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    const [row] = await (await getFleetOrm(this.config.db)).em.fork().getConnection().execute<Row[]>(
      `select id, day::text as day, time_zone, summary, created_at from fleet_device_insight_digests
       where tenant_id = ? and day = ?::date`,
      [tenantId, day],
    );
    if (!row) throw new NotFoundException("No device insights for that day");
    return { status: true, message: "success", data: toView(row, owned) };
  }
}

function toView(row: Row, owned: Set<string> | null) {
  const summary = typeof row.summary === "string" ? (JSON.parse(row.summary) as DeviceInsightsDigest) : row.summary;
  const digest = owned ? scopeDigest(summary, owned) : summary;
  return { ...digest, id: row.id, day: String(row.day), createdAt: new Date(row.created_at).toISOString() };
}
