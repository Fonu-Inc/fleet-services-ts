import {
  Body,
  Param,
  Inject,
  Get,
  Req,
  Patch,
  Delete,
  Controller,
  UseGuards,
  Query,
  NotFoundException,
} from "@nestjs/common";
import { ApiOperation, ApiQuery, ApiBadRequestResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { RequireIdempotency, Roles, Role, IdempotencyGuard, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { FleetRequestContext } from "./base.controller";
import { ListDevicesUseCase, ListVehicleTripsUseCase } from "./contexts/fleet/devices";
import {
  DEVICE_REPOSITORY,
  type DeviceRepository,
} from "./contexts/fleet/devices/domain/repositories/device.repository";
import {
  DRIVER_REPOSITORY,
  type DriverRepository,
} from "./contexts/fleet/drivers/domain/repositories/driver.repository";
import { Portals, OnResource, Requires } from "@shared/access";
import {
  SetVehicleStatusUseCase,
  UnassignDriverFromVehicleUseCase,
  ListVehiclesUseCase,
  RegisterVehicleGpsDeviceUseCase,
  AssignDriverToVehicleUseCase,
  GetVehicleUseCase,
  UpdateVehicleUseCase,
} from "./contexts/fleet/vehicles";
import { VehicleDriverAssignmentResponse, VehicleResponse } from "./dto/fleet.schema";
import {
  RegisterGpsDeviceDto,
  AssignDriverToVehicleDto,
  SetVehicleStatusDto,
  UpdateVehicleDto,
} from "./dto/vehicle.dto";
import { MaintenanceRecordsUseCase } from "./maintenance-records.use-case";
import { TenantScoped } from "./tenant-scoped.decorator";
import { changedFields, fieldLabel } from "./audit-changes";
import {
  VEHICLE_POSITION_REPOSITORY,
  type VehiclePositionRepository,
} from "./contexts/fleet/tracking/domain/vehicle-position.repository";
import { VehiclesControllerBase } from "./vehicles-base.controller";

@ApiTags("Vehicles")
@Portals("tenant")
@OnResource("tenant.vehicles")
@Controller("vehicles")
@TenantScoped()
@UseGuards(RolesGuard)
export class VehicleRecordController extends VehiclesControllerBase {
  constructor(
    @Inject(AuditLogService) auditLog: AuditLogService,
    @Inject(EVENT_BUS) bus: EventBus,
    @Inject(VEHICLE_POSITION_REPOSITORY) positions: VehiclePositionRepository,
    @Inject(ListVehiclesUseCase) private readonly listVehiclesUseCase: ListVehiclesUseCase,
    @Inject(ListDevicesUseCase) private readonly listDevicesUseCase: ListDevicesUseCase,
    @Inject(ListVehicleTripsUseCase) private readonly listVehicleTripsUseCase: ListVehicleTripsUseCase,
    @Inject(GetVehicleUseCase) private readonly getVehicleUseCase: GetVehicleUseCase,
    @Inject(UpdateVehicleUseCase) private readonly updateVehicleUseCase: UpdateVehicleUseCase,
    @Inject(AssignDriverToVehicleUseCase) private readonly assignDriverToVehicleUseCase: AssignDriverToVehicleUseCase,
    @Inject(UnassignDriverFromVehicleUseCase) private readonly unassignDriverFromVehicleUseCase: UnassignDriverFromVehicleUseCase,
    @Inject(SetVehicleStatusUseCase) private readonly setVehicleStatusUseCase: SetVehicleStatusUseCase,
    @Inject(RegisterVehicleGpsDeviceUseCase) private readonly registerVehicleGpsDeviceUseCase: RegisterVehicleGpsDeviceUseCase,
    @Inject(MaintenanceRecordsUseCase) private readonly maintenanceRecordsUseCase: MaintenanceRecordsUseCase,
    @Inject(DRIVER_REPOSITORY) private readonly drivers: DriverRepository,
    @Inject(DEVICE_REPOSITORY) private readonly devices: DeviceRepository,
  ) {
    super(auditLog, bus, positions);
  }

  /** Retrieve a vehicle by ID */

  @Portals("tenant", "service")
  @Get(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.DISPATCHER)
  @ApiOperation({ summary: "Get vehicle by ID" })
  @ApiQuery({ name: "view", required: false, enum: ["summary"], description: "summary returns the vehicle alone, without devices, maintenance records or trips." })
  @ApiOkResponse({ type: VehicleResponse })
  async getVehicle(@Param("id") id: string, @Req() req: FleetRequestContext, @Query("view") view?: string): Promise<VehicleResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertOwnsVehicle(this.listVehiclesUseCase, tenantId, id, req);
    const reading = this.withLatestReadings(
      tenantId,
      [id],
      this.runFleetUseCase(() => this.getVehicleUseCase.execute(id, tenantId)).then((found) => [found]),
    );
    if (view === "summary") return (await reading)[0] as unknown as VehicleResponse;
    const [[vehicle], devices, maintenanceRecords, trips] = await Promise.all([
      reading,
      this.listDevicesUseCase.execute({ tenantId, vehicleId: id }).catch(() => []),
      this.maintenanceRecordsUseCase.list(tenantId, { vehicleId: id }).catch(() => []),
      this.listVehicleTripsUseCase.execute(id, tenantId).catch(() => []),
    ]);
    return { ...vehicle, devices, maintenanceRecords, trips } as unknown as VehicleResponse;
  }

  /** Partially update a vehicle's details */

  @Patch(":id")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({ summary: "Update vehicle" })
  @ApiOkResponse({ type: VehicleResponse })
  async updateVehicle(
    @Param("id") id: string,
    @Body() payload: UpdateVehicleDto,
    @Req() req: FleetRequestContext,
  ): Promise<VehicleResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertOwnsVehicle(this.listVehiclesUseCase, tenantId, id, req);
    const before = await this.runFleetUseCase(() => this.getVehicleUseCase.execute(id, tenantId)).catch(() => null);
    const result = await this.runFleetUseCase(() =>
      this.updateVehicleUseCase.execute({ id, ...payload, tenantId }),
    ) as unknown as VehicleResponse;
    const changes = changedFields(before as Record<string, unknown> | null, payload as Record<string, unknown>);
    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: id,
      action: "vehicle.updated",
      summary: Object.keys(changes).length ? `Vehicle updated: ${Object.keys(changes).map(fieldLabel).join(", ")}` : "Vehicle updated",
      metadata: {
        ...(payload as Record<string, unknown>),
        plateNumber: (before as { plateNumber?: string } | null)?.plateNumber ?? (payload as { plateNumber?: string }).plateNumber,
        changes,
      },
    });
    return result;
  }

  /** Activate/deactivate vehicle availability for dispatch */

  @Patch(":id/status")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Set vehicle status",
    description: "Epic C (US-C04): activate/deactivate vehicle availability.",
  })
  @ApiOkResponse({ type: VehicleResponse })
  async setVehicleStatus(
    @Param("id") id: string,
    @Body() payload: SetVehicleStatusDto,
    @Req() req: FleetRequestContext,
  ): Promise<VehicleResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertOwnsVehicle(this.listVehiclesUseCase, tenantId, id, req);
    const result = await this.runFleetUseCase(() =>
      this.setVehicleStatusUseCase.execute({ id, status: payload.status, tenantId }),
    ) as unknown as VehicleResponse;
    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: id,
      action: "vehicle.status.updated",
      summary: "Vehicle status updated",
      metadata: { status: payload.status },
    });
    return result;
  }

  /** Assign a driver to a vehicle (US-C03) */

  @Requires("tenant.dispatch.manage")
  @Patch(":id/assignment")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Assign driver to vehicle",
    description: "Epic C (US-C03): assign a driver record to a vehicle record.",
  })
  @ApiOkResponse({ type: VehicleDriverAssignmentResponse })
  @ApiBadRequestResponse({ description: "Invalid assignment rule (tenant/state mismatch)" })
  async assignDriverToVehicle(
    @Param("id") vehicleId: string,
    @Body() payload: AssignDriverToVehicleDto,
    @Req() req: FleetRequestContext,
  ): Promise<VehicleDriverAssignmentResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsVia(this.listVehiclesUseCase, tenantId, req);
    this.assertAmongOwned(owned, [vehicleId]);
    if (owned) {
      // Taking another operator's driver onto your truck would hand you that driver's record.
      const driver = await this.drivers.findById(payload.driverId, tenantId);
      if (driver?.assignedVehicleId && !owned.has(driver.assignedVehicleId)) throw new NotFoundException("Driver not found");
    }
    const result = await this.runFleetUseCase(() =>
      this.assignDriverToVehicleUseCase.execute({
        vehicleId,
        driverId: payload.driverId,
        tenantId,
      }),
    ) as unknown as VehicleDriverAssignmentResponse;
    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: vehicleId,
      action: "vehicle.driver.assigned",
      summary: "Driver assigned to vehicle",
      metadata: { driverId: payload.driverId },
    });
    return result;
  }

  /** Remove current driver assignment from a vehicle */

  @Requires("tenant.dispatch.manage")
  @Delete(":id/assignment")
  @Roles(Role.ENTERPRISE_ADMIN, Role.DISPATCHER)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({ summary: "Unassign driver from vehicle" })
  @ApiOkResponse({ type: VehicleResponse })
  async unassignDriverFromVehicle(
    @Param("id") vehicleId: string,
    @Req() req: FleetRequestContext,
  ): Promise<VehicleResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertOwnsVehicle(this.listVehiclesUseCase, tenantId, vehicleId, req);
    const result = await this.runFleetUseCase(() =>
      this.unassignDriverFromVehicleUseCase.execute(vehicleId, tenantId),
    ) as unknown as VehicleResponse;
    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: vehicleId,
      action: "vehicle.driver.unassigned",
      summary: "Driver unassigned from vehicle",
    });
    return result;
  }

  /** Register or replace GPS hardware mapped to a vehicle */

  @Patch(":id/gps-device")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR)
  @RequireIdempotency()
  @UseGuards(IdempotencyGuard)
  @ApiOperation({
    summary: "Register GPS device on vehicle",
    description: "Epic C (US-C08): map a GPS device to a vehicle.",
  })
  @ApiOkResponse({ type: VehicleResponse })
  async registerGpsDevice(
    @Param("id") vehicleId: string,
    @Body() payload: RegisterGpsDeviceDto,
    @Req() req: FleetRequestContext,
  ): Promise<VehicleResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const owned = await this.ownedVehicleIdsVia(this.listVehiclesUseCase, tenantId, req);
    this.assertAmongOwned(owned, [vehicleId]);
    if (owned) {
      // Registering moves the IMEI off whatever vehicle holds it, so it must not be another operator's.
      const device = await this.devices.findByImei(payload.imei, tenantId);
      if (device?.vehicleId && !owned.has(device.vehicleId)) throw new NotFoundException("Device not found");
    }
    const result = await this.runFleetUseCase(() =>
      this.registerVehicleGpsDeviceUseCase.execute({
        vehicleId,
        ...payload,
        tenantId,
      }),
    ) as unknown as VehicleResponse;
    await this.recordActivity(req, {
      entityType: "vehicle",
      entityId: vehicleId,
      action: "vehicle.gps_device.registered",
      summary: "Vehicle GPS device registered",
      metadata: {
        imei: payload.imei,
        manufacturer: payload.manufacturer,
        model: payload.model,
        firmwareVersion: payload.firmwareVersion,
      },
    });
    return result;
  }
}
