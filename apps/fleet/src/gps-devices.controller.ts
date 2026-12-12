import {
  Inject,
  Get,
  Req,
  Controller,
  UseGuards,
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
import { ListGpsDevicesUseCase, ListVehiclesUseCase } from "./contexts/fleet/vehicles";
import { GpsDeviceListResponse } from "./dto/fleet.schema";
import { GpsDeviceListQueryDto } from "./dto/vehicle.dto";
import { TenantScoped } from "./tenant-scoped.decorator";
import { Portals, OnResource } from "@shared/access";

@ApiTags("GPS Devices")
@Portals("tenant")
@OnResource("tenant.devices")
@Controller("gps-devices")
@TenantScoped()
@UseGuards(RolesGuard)
export class GpsDevicesController extends BaseFleetController {
  constructor(
    @Inject(AuditLogService) protected readonly auditLog: AuditLogService,
    @Inject(EVENT_BUS) protected readonly bus: EventBus,
    @Inject(ListGpsDevicesUseCase) private readonly listGpsDevicesUseCase: ListGpsDevicesUseCase,
    @Inject(ListVehiclesUseCase) private readonly listVehiclesUseCase: ListVehiclesUseCase,
  ) {
    super(auditLog, bus);
  }

  @Get()
  @Roles(
    Role.ENTERPRISE_ADMIN,
    Role.OWNER_OPERATOR,
    Role.OPERATIONS_MANAGER,
    Role.DISPATCHER,
    Role.FINANCE_VIEWER,
  )
  @ApiOperation({
    summary: "List GPS devices",
    description: "Legacy alias for device inventory with vehicle mapping details preserved for older clients.",
  })
  @ApiQuery({ name: "query", required: false, type: String })
  @ApiQuery({ name: "vehicleStatus", required: false, enum: ["active", "inactive"] })
  @ApiOkResponse({ type: GpsDeviceListResponse })
  async listGpsDevices(@Query() query: GpsDeviceListQueryDto, @Req() req: FleetRequestContext): Promise<GpsDeviceListResponse> {
    const tenantId = this.tenantIdFromRequest(req);
    const devices = await this.listGpsDevicesUseCase.execute({
      query: query.query,
      vehicleStatus: query.vehicleStatus,
      tenantId,
    });
    const owned = await this.ownedVehicleIdsVia(this.listVehiclesUseCase, tenantId, req);
    return {
      status: true,
      message: "success",
      data: owned ? devices.filter((device) => device.vehicleId !== null && owned.has(device.vehicleId)) : devices,
    } as GpsDeviceListResponse;
  }

  /** Register a new vehicle in the fleet */
}
