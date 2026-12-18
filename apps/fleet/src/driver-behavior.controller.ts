import { Body, Param, Inject, Get, Req, Delete, Controller, UseGuards, Post, Query } from "@nestjs/common";
import {
  ApiCreatedResponse,
  ApiOperation,
  ApiQuery,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";
import { ErrorResponse } from "@shared/openapi";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Roles, Role, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import type { ViolationType } from "./violations.domain";
import { ViolationsService } from "./violations.service";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { DriverBehaviorUseCase } from "./contexts/fleet/drivers/application/use-cases/driver-behavior.use-case";
import { DriverFatigueUseCase } from "./contexts/fleet/drivers/application/use-cases/driver-fatigue.use-case";
import { BEHAVIOR_SEVERITIES, type StoredBehaviorEvent } from "./contexts/fleet/drivers/domain/driver-behavior";
import { Portals, OnResource, Requires } from "@shared/access";
import { paginate } from "@shared/pagination";
import { FleetRequestContext } from "./base.controller";
import { ListDriversUseCase } from "./contexts/fleet/drivers";
import {
  DriverRankingQueryDto,
  RecordBehaviorEventDto,
  MarkAlertsReadDto,
  RunFatigueAnalysisDto,
} from "./dto/driver.dto";
import {
  BehaviorEventListResponse,
  DeletedBehaviorEventResponse,
  DriverBehaviorRankingResponse,
  DriverBehaviorSummaryResponse,
  DriverFatigueResponse,
  FatigueAnalysisResponse,
  FatigueSummaryResponse,
  FeatureDisabledErrorResponse,
  GeofenceAlertFeedResponse,
  GeofenceAlertsMarkedReadResponse,
  RecordedBehaviorEventResponse,
} from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import { on } from "@shared/errors";
import { DriversControllerBase } from "./drivers-base.controller";

@ApiTags("Drivers")
@Portals("tenant")
@OnResource("tenant.drivers")
@Controller("drivers")
@TenantScoped()
@UseGuards(RolesGuard)
export class DriverBehaviorController extends DriversControllerBase {
  constructor(
    @Inject(AuditLogService) auditLog: AuditLogService,
    @Inject(EVENT_BUS) bus: EventBus,
    @Inject(ListDriversUseCase) listDriversUseCase: ListDriversUseCase,
    @Inject(VEHICLE_REPOSITORY) vehicleRepository: VehicleRepository,
    @Inject(DriverBehaviorUseCase) private readonly driverBehaviorUseCase: DriverBehaviorUseCase,
    @Inject(DriverFatigueUseCase) private readonly driverFatigueUseCase: DriverFatigueUseCase,
    @Inject(ViolationsService) private readonly violations: ViolationsService,
  ) {
    super(auditLog, bus, listDriversUseCase, vehicleRepository);
  }

  @Get("behavior/summary")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Behaviour tab summary",
    description: "Average score, 24-hour event counts, zone entries and exits, and unread geofence alerts.",
  })
  @ApiQuery({ name: "period_days", required: false, type: Number })
  @ApiOkResponse({ type: DriverBehaviorSummaryResponse })
  async getBehaviorSummary(@Query("period_days") periodDays: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.driverBehaviorUseCase.summary(
      tenantId,
      parseInt(periodDays ?? "30", 10),
      req.user?.userId ?? "system",
      await this.ownedDriverIds(tenantId, req),
      await this.ownedVehicleIds(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Get("behavior/ranking")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Driver performance ranking",
    description:
      "Drivers ranked by behaviour score, with the four dimension scores and event counts. Scored drivers come first by score; drivers with no events in the period follow by name, with rank, scores.overall null and band unscored.",
  })
  @ApiQuery({ name: "period_days", required: false, type: Number })
  @ApiOkResponse({ type: DriverBehaviorRankingResponse })
  async getBehaviorRanking(@Query() query: DriverRankingQueryDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const ranking = await this.driverBehaviorUseCase.ranking(
      tenantId,
      parseInt(query.period_days ?? "30", 10),
      await this.ownedDriverIds(tenantId, req),
    );
    const { items, meta } = paginate(ranking.items, query);
    return { status: true, message: "success", data: { ...ranking, items }, meta };
  }

  @Get("behavior/events")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Recent behaviour events",
    description: "Telemetry-derived events with speed and severity, plus the critical counter on the tab.",
  })
  @ApiQuery({ name: "period_days", required: false, type: Number })
  @ApiQuery({ name: "severity", required: false, enum: BEHAVIOR_SEVERITIES })
  @ApiQuery({ name: "driverId", required: false, type: String })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiOkResponse({ type: BehaviorEventListResponse })
  async getBehaviorEvents(
    @Query("period_days") periodDays: string,
    @Query("severity") severity: string,
    @Query("driverId") driverId: string,
    @Query("limit") limit: string,
    @Req() req: FleetRequestContext,
  ) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.driverBehaviorUseCase.listEvents(
      tenantId,
      {
        periodDays: parseInt(periodDays ?? "30", 10),
        severity: severity || undefined,
        driverId: driverId || undefined,
        limit: limit ? parseInt(limit, 10) : undefined,
      },
      await this.ownedDriverIds(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Post("behavior/events")
  @Roles(Role.ENTERPRISE_ADMIN)
  @ApiOperation({
    summary: "Record a behaviour event",
    description:
      "Ingest point for telemetry-derived events. The producer that classifies harsh driving from position deltas is not built yet (TD-3), so today this is written by integrations and tests.",
  })
  @ApiCreatedResponse({ type: RecordedBehaviorEventResponse })
  @ApiBadRequestResponse({ description: "Unknown type or severity" })
  async recordBehaviorEvent(@Body() payload: RecordBehaviorEventDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, payload.driverId);
    if (payload.vehicleId) this.assertAmongOwned(await this.ownedVehicleIdsFor(this.vehicleRepository, tenantId, req), [payload.vehicleId]);
    const data = await this.driverBehaviorUseCase.recordEvent(tenantId, payload);
    if (!data) return { status: true, message: "Not recorded: no active violation rule covers this event type", data: null };
    await this.violations.onHarshEvent({
      tenantId,
      type: payload.type as ViolationType,
      vehicleId: payload.vehicleId ?? null,
      driverId: payload.driverId,
      latitude: payload.latitude ?? null,
      longitude: payload.longitude ?? null,
      at: new Date(data.occurredAt),
      sourceKey: `event:${data.id}`,
    });
    return { status: true, message: "Event recorded", data };
  }

  @Delete("behavior/events/:eventId")
  @Roles(Role.ENTERPRISE_ADMIN)
  @ApiOperation({
    summary: "Delete a behaviour event",
    description:
      "Removes an event recorded by mistake, such as a test event skewing a driver's score. Audit-logged against the driver.",
  })
  @ApiOkResponse({ type: DeletedBehaviorEventResponse })
  @ApiNotFoundResponse({
    type: ErrorResponse,
    description: "Unknown id, another tenant's event, or an event on a driver outside the caller's scope",
  })
  async deleteBehaviorEvent(@Param("eventId") eventId: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const event = await this.driverBehaviorUseCase.deleteEvent(
      tenantId,
      eventId,
      await this.ownedDriverIds(tenantId, req),
    );
    await this.auditBehaviorEventDeleted(req, event);
    return { status: true, message: "Event deleted", data: { id: event.id, driverId: event.driverId } };
  }

  private auditBehaviorEventDeleted(req: FleetRequestContext, event: StoredBehaviorEvent): Promise<void> {
    return this.recordActivity(req, {
      entityType: event.driverId ? "driver" : "vehicle",
      entityId: event.driverId ?? event.vehicleId ?? event.id,
      action: "driver.behavior_event.deleted",
      summary: "Behaviour event deleted",
      metadata: {
        eventId: event.id,
        vehicleId: event.vehicleId,
        type: event.type,
        severity: event.severity,
        occurredAt: event.occurredAt.toISOString(),
      },
    });
  }

  @Get("behavior/geofence-alerts")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Geofence alert feed",
    description: "Zone entry, exit and dwell alerts with per-user read state.",
  })
  @ApiQuery({ name: "period_days", required: false, type: Number })
  @ApiOkResponse({ type: GeofenceAlertFeedResponse })
  async getGeofenceAlerts(@Query("period_days") periodDays: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.driverBehaviorUseCase.geofenceAlertFeed(
      tenantId,
      parseInt(periodDays ?? "7", 10),
      req.user?.userId ?? "system",
      await this.ownedVehicleIds(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Post("behavior/geofence-alerts/read")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  // Read state is the caller's own, so whoever may read the feed may mark it.
  @Requires("tenant.drivers.read")
  @ApiOperation({
    summary: "Mark geofence alerts read",
    description: "Read state is per person: clearing the panel does not clear it for colleagues.",
  })
  @ApiOkResponse({ type: GeofenceAlertsMarkedReadResponse })
  async markGeofenceAlertsRead(@Body() payload: MarkAlertsReadDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.driverBehaviorUseCase.markGeofenceAlertsRead(
      tenantId,
      req.user?.userId ?? "system",
      payload.alertIds,
      await this.ownedVehicleIds(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Get("fatigue/summary")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Fatigue AI summary",
    description:
      "Optional feature, off unless DRIVER_FATIGUE_ENABLED is set. Returns 503 when disabled so the tab can render its own empty state.",
  })
  @ApiOkResponse({ type: FatigueSummaryResponse })
  @ApiServiceUnavailableResponse({ type: FeatureDisabledErrorResponse, description: "Fatigue detection is switched off" })
  async getFatigueSummary(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.driverFatigueUseCase.summary(
      tenantId,
      await this.ownedDriverIds(tenantId, req),
    );
    return { status: true, message: "success", data };
  }

  @Get(":id/fatigue")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Fatigue status and history for one driver" })
  @ApiOkResponse({ type: DriverFatigueResponse })
  @ApiServiceUnavailableResponse({ type: FeatureDisabledErrorResponse, description: "Fatigue detection is switched off" })
  async getDriverFatigue(@Param("id") id: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const data = await this.driverFatigueUseCase.forDriver(tenantId, id);
    return { status: true, message: "success", data };
  }

  @Post(":id/fatigue/run")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Run a fatigue analysis",
    description:
      "The Run Analysis button. Scores from recorded driving time and behaviour events only; dataQuality is always partial until driver-facing hardware exists.",
  })
  @ApiCreatedResponse({ type: FatigueAnalysisResponse })
  @ApiServiceUnavailableResponse({ type: FeatureDisabledErrorResponse, description: "Fatigue detection is switched off" })
  async runFatigueAnalysis(
    @Param("id") id: string,
    @Body() payload: RunFatigueAnalysisDto,
    @Req() req: FleetRequestContext,
  ) {
    const scopedTenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(scopedTenantId, req, id);
    const data = await this.driverFatigueUseCase.run(
      scopedTenantId,
      id,
      payload?.drivingMinutes,
      payload?.breakMinutes ?? null,
    );
    return { status: true, message: "Analysis complete", data };
  }

}
