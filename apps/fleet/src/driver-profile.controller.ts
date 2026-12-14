import { Body, Param, Inject, Get, Req, Patch, Delete, Controller, UseGuards, Query } from "@nestjs/common";
import { ApiOperation, ApiQuery, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { RequireIdempotency, Roles, Role, IdempotencyGuard, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { DriverDetailUseCase } from "./contexts/fleet/drivers/application/use-cases/driver-detail.use-case";
import { DriverBehaviorUseCase } from "./contexts/fleet/drivers/application/use-cases/driver-behavior.use-case";
import { scoreBandFor } from "./contexts/fleet/drivers/domain/driver-roster";
import { Portals, OnResource, Requires } from "@shared/access";
import { FleetRequestContext } from "./base.controller";
import {
  GetDriverUseCase,
  DeleteDriverUseCase,
  ListDriversUseCase,
  SetDriverStatusUseCase,
  UpdateDriverContactChannelsUseCase,
  UpdateDriverUseCase,
} from "./contexts/fleet/drivers";
import { normalizeDriverStatus } from "./contexts/fleet/drivers/domain/entities/driver.entity";
import { SetDriverStatusDto, UpdateDriverContactChannelsDto, UpdateDriverDto } from "./dto/driver.dto";
import { DriverBehaviorResponse, DriverResponse, ScoredDriverResponse } from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import { DriversControllerBase } from "./drivers-base.controller";

@ApiTags("Drivers")
@Portals("tenant")
@OnResource("tenant.drivers")
@Controller("drivers")
@TenantScoped()
@UseGuards(RolesGuard)
export class DriverProfileController extends DriversControllerBase {
  constructor(
    @Inject(AuditLogService) auditLog: AuditLogService,
    @Inject(EVENT_BUS) bus: EventBus,
    @Inject(ListDriversUseCase) listDriversUseCase: ListDriversUseCase,
    @Inject(VEHICLE_REPOSITORY) vehicleRepository: VehicleRepository,
    @Inject(GetDriverUseCase) private readonly getDriverUseCase: GetDriverUseCase,
    @Inject(UpdateDriverUseCase) private readonly updateDriverUseCase: UpdateDriverUseCase,
    @Inject(DeleteDriverUseCase) private readonly deleteDriverUseCase: DeleteDriverUseCase,
    @Inject(SetDriverStatusUseCase) private readonly setDriverStatusUseCase: SetDriverStatusUseCase,
    @Inject(UpdateDriverContactChannelsUseCase) private readonly updateDriverContactChannelsUseCase: UpdateDriverContactChannelsUseCase,
    @Inject(DriverDetailUseCase) private readonly driverDetailUseCase: DriverDetailUseCase,
    @Inject(DriverBehaviorUseCase) private readonly driverBehaviorUseCase: DriverBehaviorUseCase,
  ) {
    super(auditLog, bus, listDriversUseCase, vehicleRepository);
  }

  @Get(":id/detail")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({
    summary: "Driver detail",
    description:
      "Everything behind View Details: header counters, score breakdown with its inputs, contact and consent, licence state, safety overview and recent trips.",
  })
  @ApiOkResponse({ description: "Driver detail" })
  async getDriverDetail(@Param("id") id: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const data = await this.driverDetailUseCase.execute(tenantId, id);
    return { status: true, message: "success", data };
  }

  @Get(":id/behavior")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Behaviour scores and recent events for one driver" })
  @ApiQuery({ name: "period_days", required: false, type: Number })
  @ApiOkResponse({ type: DriverBehaviorResponse })
  async getDriverBehavior(
    @Param("id") id: string,
    @Query("period_days") periodDays: string,
    @Req() req: FleetRequestContext,
  ) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const data = await this.driverBehaviorUseCase.driverBehavior(
      tenantId,
      id,
      parseInt(periodDays ?? "30", 10),
    );
    return { status: true, message: "success", data };
  }

  /** Retrieve a driver by ID */

  @Portals("tenant", "service")
  @Get(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @ApiOperation({ summary: "Get driver by ID" })
  @ApiOkResponse({ type: ScoredDriverResponse })
  async getDriver(@Param("id") id: string, @Req() req: FleetRequestContext): Promise<ScoredDriverResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const driver = await this.runFleetUseCase(() => this.getDriverUseCase.execute(id, tenantId));
    const scores = await this.driverBehaviorUseCase.scoresForDrivers(tenantId, [id]);
    const behaviorScore = scores.get(id)?.overall ?? null;
    return { ...driver, behaviorScore, scoreBand: scoreBandFor(behaviorScore) } as unknown as ScoredDriverResponse;
  }

  /** Partially update a driver's details */

  @Patch(":id")
  @Roles(Role.ENTERPRISE_ADMIN)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({ summary: "Update driver" })
  @ApiOkResponse({ type: DriverResponse })
  async updateDriver(
    @Param("id") id: string,
    @Body() payload: UpdateDriverDto,
    @Req() req: FleetRequestContext,
  ): Promise<DriverResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const result = await this.runFleetUseCase(() =>
      this.updateDriverUseCase.execute({ id, ...payload, tenantId }),
    ) as unknown as DriverResponse;
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: id,
      action: "driver.updated",
      summary: "Driver updated",
      metadata: payload as Record<string, unknown>,
    });
    return result;
  }

  /** Activate/deactivate driver availability for dispatch */

  @Patch(":id/status")
  @Roles(Role.ENTERPRISE_ADMIN)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Set driver status",
    description: "Epic C (US-C04): activate/deactivate driver availability.",
  })
  @ApiOkResponse({ type: DriverResponse })
  async setDriverStatus(
    @Param("id") id: string,
    @Body() payload: SetDriverStatusDto,
    @Req() req: FleetRequestContext,
  ): Promise<DriverResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const result = await this.runFleetUseCase(() =>
      this.setDriverStatusUseCase.execute({
        id,
        tenantId,
        status: normalizeDriverStatus(payload.status) ?? "active",
      }),
    ) as unknown as DriverResponse;
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: id,
      action: "driver.status.updated",
      summary: "Driver status updated",
      metadata: {
        status: normalizeDriverStatus(payload.status) ?? "active",
      },
    });
    return result;
  }

  /** Manage WhatsApp/SMS/voice contact channels used for dispatch communication */

  @Requires("tenant.drivers.read", "tenant.messaging.manage")
  @Patch(":id/contact-channels")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Update driver contact channels",
    description: "Epic C (US-C07): manage driver WhatsApp/SMS/voice channels.",
  })
  @ApiOkResponse({ type: DriverResponse })
  async updateDriverContactChannels(
    @Param("id") id: string,
    @Body() payload: UpdateDriverContactChannelsDto,
    @Req() req: FleetRequestContext,
  ): Promise<DriverResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertDriverInScope(tenantId, req, id);
    const result = await this.runFleetUseCase(() =>
      this.updateDriverContactChannelsUseCase.execute({
        id,
        tenantId,
        channels: payload,
      }),
    ) as unknown as DriverResponse;
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: id,
      action: "driver.contact_channels.updated",
      summary: "Driver contact channels updated",
      metadata: payload as Record<string, unknown>,
    });
    return result;
  }

  /** Remove a driver record */

  @Delete(":id")
  @Roles(Role.ENTERPRISE_ADMIN)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({ summary: "Delete driver" })
  @ApiOkResponse({ type: DriverResponse })
  async deleteDriver(@Param("id") id: string, @Req() req: FleetRequestContext): Promise<DriverResponse> {
    const result = await this.runFleetUseCase(() =>
      this.deleteDriverUseCase.execute(id, this.tenantIdFromRequest(req)),
    ) as unknown as DriverResponse;
    await this.recordActivity(req, {
      entityType: "driver",
      entityId: id,
      action: "driver.deleted",
      summary: "Driver deleted",
    });
    return result;
  }
}
