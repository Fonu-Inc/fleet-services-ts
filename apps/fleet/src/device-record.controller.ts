import { Body, Param, Inject, Get, Req, Patch, Delete, Controller, UseGuards, Post, Query } from "@nestjs/common";
import { ApiOperation, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { RequireIdempotency, Roles, Role, IdempotencyGuard, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { BaseFleetController, FleetRequestContext } from "./base.controller";
import {
  ValidateDeviceAssignmentUseCase,
  DeleteDeviceUseCase,
  UpdateDeviceUseCase,
  UnassignDeviceFromVehicleUseCase,
  AssignDeviceToVehicleUseCase,
  GetDeviceUseCase,
  SetDeviceLifecycleStatusUseCase,
  SuspendDeviceUseCase,
  ReinstateDeviceUseCase,
} from "./contexts/fleet/devices";
import { DeviceAssignmentValidationResponse, DeviceResponse } from "./dto/fleet.schema";
import {
  SetDeviceLifecycleStatusDto,
  SuspendDeviceDto,
  AssignDeviceToVehicleDto,
  SetDeviceFirmwareDto,
  UpdateDeviceDto,
  DeviceAssignmentValidationQueryDto,
} from "./dto/vehicle.dto";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource } from "@shared/access";
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from "./contexts/fleet/vehicles/domain/repositories/vehicle.repository";
import { DeviceNotFoundError } from "./contexts/fleet/devices/domain/errors/device-not-found.error";

@ApiTags("Devices")
@Portals("tenant")
@OnResource("tenant.devices")
@Controller("devices")
@TenantScoped()
@UseGuards(RolesGuard)
export class DeviceRecordController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(GetDeviceUseCase) private readonly getDeviceUseCase: GetDeviceUseCase,
    @Inject(UpdateDeviceUseCase) private readonly updateDeviceUseCase: UpdateDeviceUseCase,
    @Inject(DeleteDeviceUseCase) private readonly deleteDeviceUseCase: DeleteDeviceUseCase,
    @Inject(AssignDeviceToVehicleUseCase) private readonly assignDeviceToVehicleUseCase: AssignDeviceToVehicleUseCase,
    @Inject(UnassignDeviceFromVehicleUseCase) private readonly unassignDeviceFromVehicleUseCase: UnassignDeviceFromVehicleUseCase,
    @Inject(SetDeviceLifecycleStatusUseCase) private readonly setDeviceLifecycleStatusUseCase: SetDeviceLifecycleStatusUseCase,
    @Inject(ValidateDeviceAssignmentUseCase) private readonly validateDeviceAssignmentUseCase: ValidateDeviceAssignmentUseCase,
    @Inject(SuspendDeviceUseCase) private readonly suspendDeviceUseCase: SuspendDeviceUseCase,
    @Inject(ReinstateDeviceUseCase) private readonly reinstateDeviceUseCase: ReinstateDeviceUseCase,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
  ) {
    super(auditLog, bus);
  }

  @Get(":id")
  @Roles(
    Role.ENTERPRISE_ADMIN,
    Role.OWNER_OPERATOR,
    Role.OPERATIONS_MANAGER,
    Role.DISPATCHER,
    Role.FINANCE_VIEWER,
  )
  @ApiOperation({ summary: "Get device by ID" })
  @ApiOkResponse({ type: DeviceResponse })
  async getDevice(@Param("id") id: string, @Req() req: FleetRequestContext): Promise<DeviceResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    return this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req);
      return this.getDeviceUseCase.execute(id, tenantId);
    }) as unknown as Promise<DeviceResponse>;
  }

  @Patch(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({ summary: "Update device" })
  @ApiOkResponse({ type: DeviceResponse })
  async updateDevice(
    @Param("id") id: string,
    @Body() payload: UpdateDeviceDto,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const result = await this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req);
      return this.updateDeviceUseCase.execute({ id, ...payload, tenantId });
    }) as unknown as DeviceResponse;
    await this.recordActivity(req, {
      entityType: "device",
      entityId: id,
      action: "device.updated",
      summary: "Device updated",
      metadata: payload as Record<string, unknown>,
    });
    return result;
  }

  @Patch(":id/lifecycle")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Set device lifecycle status",
    description:
      "Allowed moves: registered → config_pending or configured; config_pending → configured or faulty; configured → verified_online or faulty; verified_online → assignable or faulty; assignable → faulty (assigned only through PATCH /assignment); assigned → assignable or faulty; faulty → config_pending or configured, so a repaired device is reconfigured and verified again. Decommissioning is permanent and platform-only. Suspension has its own route. Any other move is a 400.",
  })
  @ApiOkResponse({ type: DeviceResponse })
  async setDeviceLifecycleStatus(
    @Param("id") id: string,
    @Body() payload: SetDeviceLifecycleStatusDto,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const result = await this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req);
      return this.setDeviceLifecycleStatusUseCase.execute({ id, lifecycleStatus: payload.lifecycleStatus, tenantId });
    }) as unknown as DeviceResponse;
    await this.recordActivity(req, {
      entityType: "device",
      entityId: id,
      action: "device.lifecycle.updated",
      summary: "Device lifecycle status updated",
      metadata: { lifecycleStatus: payload.lifecycleStatus },
    });
    return result;
  }

  @Post(":id/suspend")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Suspend a device",
    description:
      "Takes the device out of service and releases its vehicle assignment. Reinstating returns it to where it was (an assigned device comes back assignable). A decommissioned or already suspended device is a 400.",
  })
  @ApiOkResponse({ type: DeviceResponse })
  async suspendDevice(@Param("id") id: string, @Body() payload: SuspendDeviceDto, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req);
      return this.suspendDeviceUseCase.execute(id, payload?.reason ?? null, tenantId);
    });
    await this.recordActivity(req, {
      entityType: "device",
      entityId: id,
      action: "device.suspended",
      summary: "Device suspended",
      metadata: { reason: payload?.reason ?? null },
    });
    return { status: true, message: "Device suspended", data } as unknown as DeviceResponse;
  }

  @Post(":id/reinstate")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({
    summary: "Reinstate a device the tenant suspended",
    description:
      "Only a suspension the tenant made can be lifted here. A device the platform suspended answers 400 and stays suspended until the platform reinstates it.",
  })
  @ApiOkResponse({ type: DeviceResponse })
  async reinstateDevice(@Param("id") id: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const data = await this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req);
      return this.reinstateDeviceUseCase.execute(id, tenantId);
    });
    await this.recordActivity(req, {
      entityType: "device",
      entityId: id,
      action: "device.reinstated",
      summary: "Device reinstated",
    });
    return { status: true, message: "Device reinstated", data } as unknown as DeviceResponse;
  }

  @Patch(":id/firmware")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({ summary: "Update device firmware version" })
  @ApiOkResponse({ type: DeviceResponse })
  async setDeviceFirmware(
    @Param("id") id: string,
    @Body() payload: SetDeviceFirmwareDto,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const result = (await this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req);
      return this.updateDeviceUseCase.execute({ id, firmwareVersion: payload.firmwareVersion, tenantId });
    })) as unknown as DeviceResponse;
    await this.recordActivity(req, {
      entityType: "device",
      entityId: id,
      action: "device.firmware.updated",
      summary: "Device firmware updated",
      metadata: { firmwareVersion: payload.firmwareVersion },
    });
    return result;
  }

  @Get(":id/assignment/validate")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({
    summary: "Validate device assignment",
    description: "Checks whether a device can be assigned to a specific vehicle before the UI submits the actual assignment.",
  })
  @ApiOkResponse({ type: DeviceAssignmentValidationResponse })
  async validateDeviceAssignment(
    @Param("id") id: string,
    @Query() query: DeviceAssignmentValidationQueryDto,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceAssignmentValidationResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    return this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req, query.vehicleId);
      return this.validateDeviceAssignmentUseCase.execute(id, query.vehicleId, tenantId);
    }) as unknown as DeviceAssignmentValidationResponse;
  }

  @Patch(":id/assignment")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Assign device to vehicle",
    description: "Assigns a standalone device inventory record to a fleet vehicle.",
  })
  @ApiOkResponse({ type: DeviceResponse })
  async assignDeviceToVehicle(
    @Param("id") id: string,
    @Body() payload: AssignDeviceToVehicleDto,
    @Req() req: FleetRequestContext,
  ): Promise<DeviceResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const result = await this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req, payload.vehicleId);
      return this.assignDeviceToVehicleUseCase.execute({ deviceId: id, vehicleId: payload.vehicleId, tenantId });
    }) as unknown as DeviceResponse;
    await this.recordActivity(req, {
      entityType: "device",
      entityId: id,
      action: "device.assigned",
      summary: "Device assigned to vehicle",
      metadata: { vehicleId: payload.vehicleId },
    });
    return result;
  }

  @Delete(":id/assignment")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({ summary: "Unassign device from vehicle" })
  @ApiOkResponse({ type: DeviceResponse })
  async unassignDeviceFromVehicle(@Param("id") id: string, @Req() req: FleetRequestContext): Promise<DeviceResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const result = await this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req);
      return this.unassignDeviceFromVehicleUseCase.execute(id, tenantId);
    }) as unknown as DeviceResponse;
    await this.recordActivity(req, {
      entityType: "device",
      entityId: id,
      action: "device.unassigned",
      summary: "Device unassigned from vehicle",
    });
    return result;
  }

  @Delete(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({ summary: "Delete device" })
  @ApiOkResponse({ type: DeviceResponse })
  async deleteDevice(@Param("id") id: string, @Req() req: FleetRequestContext): Promise<DeviceResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const result = await this.runFleetUseCase(async () => {
      await this.assertDeviceInScope(id, tenantId, req);
      return this.deleteDeviceUseCase.execute(id, tenantId);
    }) as unknown as DeviceResponse;
    await this.recordActivity(req, {
      entityType: "device",
      entityId: id,
      action: "device.deleted",
      summary: "Device deleted",
    });
    return result;
  }

  /**
   * An owner operator may touch only devices installed on their own vehicles; any
   * other device reads as not found. A target vehicle must be theirs too.
   */
  private async assertDeviceInScope(id: string, tenantId: string, req: FleetRequestContext, targetVehicleId?: string) {
    const owned = await this.ownedVehicleIdsFor(this.vehicles, tenantId, req);
    if (!owned) return;
    const device = await this.getDeviceUseCase.execute(id, tenantId);
    if (!device.vehicleId || !owned.has(device.vehicleId)) throw new DeviceNotFoundError(id);
    if (targetVehicleId) this.assertAmongOwned(owned, [targetVehicleId]);
  }
}
