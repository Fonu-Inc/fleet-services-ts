import { BadRequestException, Param, Inject, Get, Req, Controller, UseGuards, Query } from "@nestjs/common";
import { ApiOperation, ApiQuery, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { EVENT_BUS, type EventBus } from "@shared/eventbus";
import { Roles, Role, RolesGuard } from "@shared/rbac";
import { AuditLogService } from "./audit-log.service";
import { FleetRequestContext } from "./base.controller";
import { Portals, OnResource } from "@shared/access";
import { ListVehiclesUseCase, GetVehicleUseCase } from "./contexts/fleet/vehicles";
import { NearestVehicleListResponse, VehicleHealthResponse, VehicleHealthListResponse } from "./dto/fleet.schema";
import { TenantScoped } from "./tenant-scoped.decorator";
import {
  VEHICLE_POSITION_REPOSITORY,
  type VehiclePosition,
  type VehiclePositionRepository,
} from "./contexts/fleet/tracking/domain/vehicle-position.repository";
import { VehiclesControllerBase } from "./vehicles-base.controller";

function isCoordinate({ lat, lng }: { lat: number; lng: number }): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

type HealthVehicle = {
  id: string;
  plateNumber: string;
  model: string;
  assignedDriverId: string | null;
  gpsDevice?: { imei: string } | null;
};

@ApiTags("Vehicles")
@Portals("tenant")
@OnResource("tenant.vehicles")
@Controller("vehicles")
@TenantScoped()
@UseGuards(RolesGuard)
export class VehicleHealthController extends VehiclesControllerBase {
  constructor(
    @Inject(AuditLogService) auditLog: AuditLogService,
    @Inject(EVENT_BUS) bus: EventBus,
    @Inject(VEHICLE_POSITION_REPOSITORY) positions: VehiclePositionRepository,
    @Inject(ListVehiclesUseCase) private readonly listVehiclesUseCase: ListVehiclesUseCase,
    @Inject(GetVehicleUseCase) private readonly getVehicleUseCase: GetVehicleUseCase,
  ) {
    super(auditLog, bus, positions);
  }

  private readonly HEALTH_THRESHOLD_MS = Number(process.env["VEHICLE_HEALTH_THRESHOLD_MS"] ?? 300_000);

  @Get(":vehicleId/health")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "Get last seen status" })
  @ApiOkResponse({ type: VehicleHealthResponse })
  async getVehicleHealth(@Param("vehicleId") vehicleId: string, @Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    await this.assertOwnsVehicle(this.listVehiclesUseCase, tenantId, vehicleId, req);
    const vehicle = (await this.runFleetUseCase(() =>
      this.getVehicleUseCase.execute(vehicleId, tenantId),
    )) as unknown as HealthVehicle;
    const positions = await this.positions.findByVehicleIds(tenantId, [vehicle.id]);
    return { status: true, data: this.buildHealth(vehicle, positions.get(vehicle.id)) };
  }

  @Get("health")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  @ApiOperation({ summary: "List all last seen statuses" })
  @ApiOkResponse({ type: VehicleHealthListResponse })
  async listVehicleHealth(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const vehicles = (await this.listVehiclesUseCase.execute({
      tenantId,
      ownerOperatorId: this.ownerOperatorIdFromRequest(req),
    })) as unknown as HealthVehicle[];
    const positions = await this.positions.findByVehicleIds(tenantId, vehicles.map((v) => v.id));
    const data = vehicles.map((v) => this.buildHealth(v, positions.get(v.id)));
    return { status: true, data };
  }

  @Get("nearest")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER, Role.DISPATCHER)
  @ApiOperation({ summary: "Find nearest vehicles to a coordinate" })
  @ApiQuery({ name: "lat", required: true, type: Number })
  @ApiQuery({ name: "lng", required: true, type: Number })
  @ApiQuery({ name: "limit", required: false, type: Number })
  @ApiOkResponse({ type: NearestVehicleListResponse })
  async nearestVehicles(
    @Query("lat") lat: string,
    @Query("lng") lng: string,
    @Query("limit") limit = "5",
    @Req() req: FleetRequestContext,
  ): Promise<NearestVehicleListResponse> {
    const origin = { lat: parseFloat(lat), lng: parseFloat(lng) };
    if (!isCoordinate(origin)) throw new BadRequestException("lat and lng must be a valid coordinate");
    const maxResults = parseInt(limit, 10) || 5;
    const tenantId = this.tenantIdFromRequest(req);

    const vehicles = (await this.listVehiclesUseCase.execute({
      tenantId,
      ownerOperatorId: this.ownerOperatorIdFromRequest(req),
    })) as unknown as HealthVehicle[];
    const byId = new Map(vehicles.map((v) => [v.id, v]));
    const nearest = await this.positions.nearest(tenantId, origin, [...byId.keys()], maxResults);

    const data = nearest.map((position) => {
      const v = byId.get(position.vehicleId)!;
      return {
        vehicleId: v.id,
        plateNumber: v.plateNumber,
        model: v.model,
        assignedDriverId: v.assignedDriverId,
        lat: position.lat,
        lng: position.lng,
        distanceKm: position.distanceKm,
      };
    });

    return { status: true, message: "success", data } as unknown as NearestVehicleListResponse;
  }

  private buildHealth(vehicle: HealthVehicle, entry: VehiclePosition | undefined) {
    const lastSeen = entry?.lastSeen ?? null;
    const deviceId = entry?.deviceId ?? vehicle.gpsDevice?.imei ?? null;
    const healthy = lastSeen !== null && Date.now() - lastSeen < this.HEALTH_THRESHOLD_MS;
    return {
      vehicleId: vehicle.id,
      plateNumber: vehicle.plateNumber,
      model: vehicle.model,
      assignedDriverId: vehicle.assignedDriverId,
      deviceId,
      lastSeen,
      healthy,
    };
  }
}
