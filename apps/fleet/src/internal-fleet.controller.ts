import { Get, NotFoundException, Param, Query, Req } from "@nestjs/common";
import { isOwnerOperatorLedOrganisation, Roles, Role } from "@shared/rbac";
import { FleetRequestContext } from "./base.controller";
import { Portals } from "@shared/access";
import { InternalFleetControllerBase } from "./internal-fleet-base.controller";

const LIVE_SCOPE_CALLERS = new Set(["realtime", "notification", "tracking"]);
const MAX_LABEL_IDS = 200;

function idList(raw: string | undefined): string[] {
  return [...new Set((raw ?? "").split(",").map((id) => id.trim()).filter(Boolean))].slice(0, MAX_LABEL_IDS);
}

export class InternalFleetController extends InternalFleetControllerBase {
  /**
   * Which vehicles an owner operator's live socket may carry: null (the whole
   * tenant) in their own organisation. Anyone else, or an unknown organisation,
   * gets the vehicles they own, which auth's refusal should leave unasked.
   */
  @Portals("service")
  @Get("live-scope/:userId")
  @Roles(Role.DISPATCHER)
  async liveScope(@Req() req: FleetRequestContext, @Param("userId") userId: string) {
    if (!LIVE_SCOPE_CALLERS.has(req.user?.service ?? "")) throw new NotFoundException();
    const tenantId = this.tenantIdFromRequest(req);
    const access = await this.access?.get(userId);
    if (access === null || access?.active === false || (access && access.tenantId !== tenantId)) {
      throw new NotFoundException();
    }
    if (isOwnerOperatorLedOrganisation(access?.organizationType)) {
      return { status: true, message: "success", data: { vehicleIds: null } };
    }
    const owned = await this.vehicles.findAllByOwnerOperatorId(userId, tenantId);
    return { status: true, message: "success", data: { vehicleIds: owned.map((vehicle) => vehicle.id) } };
  }

  /**
   * Active vehicles only, matching what the quota counts. A decommissioned
   * vehicle is not evidence that a fleet has outgrown its plan.
   */
  @Portals("tenant", "service")
  @Get("vehicle-count")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  async vehicleCount(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const active = await this.vehicles.findAll({ tenantId, status: "active", ownerOperatorId: this.ownerOperatorIdFromRequest(req) });

    return { status: true, message: "success", data: { tenantId, activeVehicles: active.length } };
  }

  /**
   * Vehicle and driver counts together, for a caller that needs both as one
   * capacity figure — the aggregator network screen's per-operator card.
   * Drivers counted as active/available: suspended or offline is not
   * dispatchable capacity, even though the vehicle still exists.
   */
  @Portals("tenant", "service")
  @Get("tenant-counts")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  async tenantCounts(@Req() req: FleetRequestContext) {
    const tenantId = this.tenantIdFromRequest(req);
    const [activeVehicles, allDrivers] = await Promise.all([
      this.vehicles.findAll({ tenantId, status: "active" }),
      this.drivers.findAll({ tenantId }),
    ]);
    const driverCount = allDrivers.filter((d) => d.status === "active" || d.status === "available").length;

    return {
      status: true,
      message: "success",
      data: { tenantId, vehicleCount: activeVehicles.length, driverCount },
    };
  }

  /** Readable names for vehicles and drivers by id, for auth's audit log. Ids outside the tenant are left out. */
  @Portals("service")
  @Get("record-labels")
  @Roles(Role.ENTERPRISE_ADMIN, Role.OWNER_OPERATOR, Role.OPERATIONS_MANAGER)
  async recordLabels(
    @Req() req: FleetRequestContext,
    @Query("vehicleIds") vehicleIds?: string,
    @Query("driverIds") driverIds?: string,
  ) {
    const tenantId = this.tenantIdFromRequest(req);
    const [vehicles, drivers] = await Promise.all([
      idList(vehicleIds).length ? this.vehicles.findByIds(idList(vehicleIds), tenantId) : Promise.resolve([]),
      idList(driverIds).length ? this.drivers.findByIds(idList(driverIds), tenantId) : Promise.resolve([]),
    ]);
    return {
      status: true,
      message: "success",
      data: {
        vehicles: Object.fromEntries(vehicles.map((vehicle) => [
          vehicle.id,
          [vehicle.make, vehicle.model, vehicle.plateNumber].filter(Boolean).join(" "),
        ])),
        drivers: Object.fromEntries(drivers.map((driver) => [driver.id, driver.name])),
      },
    };
  }
}
